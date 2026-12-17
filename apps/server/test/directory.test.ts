import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { PROTOCOL_HISTORY, PROTOCOL_VERSION, serverMessageSchema } from '@cc-desk-tunnel/protocol';
import { createProxyServer } from '../src/server.ts';
import { memoryDirectory } from '../src/shared-memory.ts';
import { isNewer, serviceVersion } from '../src/updates.ts';

async function directory(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'ccdt-directory-'));
  const token = randomUUID();
  const device = { id: randomUUID(), name: 'desktop' };
  const server = createProxyServer({ token, dataDir });
  const url = (await server.listen(0)).replace('http', 'ws') + '/ws';
  t.after(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const session = server.store.create(randomUUID(), 'one', 'D:\\work', device);
  async function signIn(revision?: string, password = token, protocolVersion = PROTOCOL_VERSION) {
    const socket = new WebSocket(url, revision ? ['ccdt-directory.' + revision] : []);
    await once(socket, 'open');
    const reply = once(socket, 'message');
    const closed = once(socket, 'close');
    socket.send(
      JSON.stringify({
        type: 'auth',
        token: password,
        deviceName: device.name,
        protocolVersion,
      }),
    );
    socket.send(JSON.stringify({ type: 'device', id: device.id }));
    const [raw] = await reply;
    const message = serverMessageSchema.parse(JSON.parse(raw.toString()));
    if (message.type === 'ready') socket.close();
    const [code] = await closed;
    return { message, code };
  }
  async function ready(revision?: string) {
    const { message: reply } = await signIn(revision);
    assert.equal(reply.type, 'ready');
    return reply;
  }
  return { ready, signIn, store: server.store, session, dataDir };
}

test('an old protocol cannot reuse a current directory or discover a release before authentication', async (t) => {
  const f = await directory(t);
  const full = await f.ready();
  assert.ok(full.directoryId);
  const previous = PROTOCOL_HISTORY['0.3.30'];
  assert.equal(previous, 36);
  const denied = await f.signIn(full.directoryId, randomUUID(), previous);
  assert.equal(denied.code, 4001);
  assert.equal(denied.message.type, 'connection.error');
  assert.equal(denied.message.code, 'unauthorized');
  assert.equal(denied.message.service, undefined);

  const mismatch = await f.signIn(full.directoryId, undefined, previous);
  assert.equal(mismatch.code, 4002);
  assert.equal(mismatch.message.type, 'connection.error');
  assert.equal(mismatch.message.code, 'version_mismatch');
  assert.equal(mismatch.message.service, serviceVersion());
  // The desktop upgrade connection picks the last release at or below this version.
  const current = Object.entries(PROTOCOL_HISTORY).findLast(
    ([release]) => !isNewer(release, full.version),
  );
  assert.equal(current?.[1], full.protocolVersion);
  assert.equal((await f.ready(full.directoryId)).directoryUnchanged, true);
});

test('a reconnect may reuse only the authenticated, unchanged directory it identified', async (t) => {
  const f = await directory(t);
  const full = await f.ready();
  assert.equal(full.sessions[0]?.id, f.session.id);
  assert.equal(full.projects.length, 1);
  assert.ok(full.directoryId);
  const again = await f.ready(full.directoryId);
  assert.equal(again.directoryUnchanged, true);
  assert.equal(again.directoryId, full.directoryId);
  assert.notEqual(again.connectionId, full.connectionId);
  assert.deepEqual([again.sessions, again.projects], [[], []]);
  assert.equal((await f.signIn(full.directoryId, randomUUID())).message.type, 'connection.error');
  assert.deepEqual((await f.ready()).sessions, full.sessions);
  assert.deepEqual((await f.ready(randomUUID())).projects, full.projects);
  f.store.rename(f.session.id, 'new title');
  const changed = await f.ready(full.directoryId);
  assert.equal(changed.directoryUnchanged, undefined);
  assert.notEqual(changed.directoryId, full.directoryId);
  assert.equal(changed.sessions[0]?.title, 'new title');
  f.store.delete(f.session.id);
  const empty = await f.ready(changed.directoryId);
  assert.equal(empty.directoryUnchanged, undefined);
  assert.deepEqual(empty.sessions, []);
});

test('a project change from another database handle invalidates a held directory', async (t) => {
  const f = await directory(t);
  const prior = await f.ready();
  f.store.get(f.session.id);
  const other = new DatabaseSync(join(f.dataDir, 'sessions.sqlite'));
  try {
    other.exec(
      "UPDATE projects SET name = 'renamed'; UPDATE sessions SET metadata = json_set(metadata, '$.title', 'external')",
    );
  } finally {
    other.close();
  }
  const next = await f.ready(prior.directoryId);
  assert.notEqual(next.directoryId, prior.directoryId);
  assert.equal(next.projects[0]?.name, 'renamed');
  assert.equal(next.sessions[0]?.title, 'external');
  assert.equal(f.store.history(f.session.id, randomUUID()).session.title, 'external');
  f.store.mute(f.session.id, true);
  assert.equal(f.store.list()[0]?.title, 'external');
});

test('first device registration cannot hide a concurrent project change by a SQLite trigger', async (t) => {
  const f = await directory(t);
  f.store.database.exec(
    "CREATE TRIGGER changed_on_registration AFTER INSERT ON device_names BEGIN UPDATE projects SET name = 'renamed'; END",
  );
  // ready captures the snapshot before the first device frame assigns a routing host.
  const before = await f.ready();
  assert.ok(before.directoryId);
  assert.notEqual(before.projects[0]?.name, 'renamed');
  const after = await f.ready(before.directoryId);
  assert.equal(after.directoryUnchanged, undefined);
  assert.notEqual(after.directoryId, before.directoryId);
  assert.equal(after.projects[0]?.name, 'renamed');
  assert.equal((await f.ready(after.directoryId)).directoryUnchanged, true);
});

test('external device renames invalidate both the directory and the displayed name cache', async (t) => {
  const f = await directory(t);
  const prior = await f.ready();
  const id = f.session.device!.id;
  const host = f.store.deviceNames().get(id)?.host;
  assert.ok(host);
  const other = new DatabaseSync(join(f.dataDir, 'sessions.sqlite'));
  try {
    other.prepare('UPDATE device_names SET alias = ? WHERE device_id = ?').run('Office', id);
  } finally {
    other.close();
  }
  const fresh = await f.ready(prior.directoryId);
  assert.notEqual(fresh.directoryId, prior.directoryId);
  assert.equal(fresh.sessions[0]?.device?.name, 'Office');
  assert.equal(fresh.projects[0]?.device.name, 'Office');
  assert.equal(fresh.projects[0]?.device.hostname, 'desktop');
  assert.equal(f.store.deviceNames().get(id)?.host, host);
  assert.equal((await f.ready(fresh.directoryId)).directoryUnchanged, true);
});

test('a reconnect sees queue counts and pauses but no queued message bodies in the directory', async (t) => {
  const f = await directory(t);
  const prior = await f.ready();
  const items = [{ id: randomUUID(), text: 'only visible to subscribers' }];
  f.store.saveQueue(f.session.id, { items, paused: false });
  const queued = await f.ready(prior.directoryId);
  assert.deepEqual(queued.sessions[0]?.queued, { count: 1, paused: false });
  assert.ok(!JSON.stringify(queued).includes(items[0]!.text));
  assert.equal((await f.ready(queued.directoryId)).directoryUnchanged, true);
  f.store.saveQueue(f.session.id, { items, paused: true });
  const paused = await f.ready(queued.directoryId);
  assert.deepEqual(paused.sessions[0]?.queued, { count: 1, paused: true });
  f.store.saveQueue(f.session.id, { items: [], paused: false });
  const cleared = await f.ready(paused.directoryId);
  assert.equal(cleared.sessions[0]?.id, f.session.id);
  assert.equal(cleared.sessions[0]?.queued, undefined);
});

test('a shared memory index can change the directory without any SQLite write', async (t) => {
  const f = await directory(t);
  const device = f.session.device!;
  const path = 'D:\\second';
  f.store.register(device, path);
  f.store.linkMemory(device.id, path, { deviceId: device.id, path: f.session.projectPath });
  const prior = await f.ready();
  const group = prior.projects[0]?.memory?.group;
  assert.ok(group && prior.directoryId);
  assert.equal(prior.projects.length, 2);
  const index = join(memoryDirectory(f.dataDir, group), 'MEMORY.md');
  // Equal byte counts, different numbers of lines. A file-size check alone would miss this.
  writeFileSync(index, 'a'.repeat(402));
  assert.equal((await f.ready(prior.directoryId)).directoryUnchanged, true);
  writeFileSync(index, 'a\n'.repeat(201));
  const full = await f.ready(prior.directoryId);
  assert.notEqual(full.directoryId, prior.directoryId);
  assert.deepEqual(
    full.projects.map((project) => project.memory?.overfull),
    [true, true],
  );
  assert.equal((await f.ready(full.directoryId)).directoryUnchanged, true);
  rmSync(index);
  const cleared = await f.ready(full.directoryId);
  assert.notEqual(cleared.directoryId, full.directoryId);
  assert.deepEqual(
    cleared.projects.map((project) => project.memory?.overfull),
    [undefined, undefined],
  );
});
