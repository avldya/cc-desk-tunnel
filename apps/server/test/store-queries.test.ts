import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { NativeCapabilities } from '@cc-desk-tunnel/protocol';
import { SessionStore } from '../src/store.ts';

const desktop = { id: randomUUID(), name: '台式机' };
const laptop = { id: randomUUID(), name: '笔记本' };
const capabilities = (command: string): NativeCapabilities => ({
  type: 'native.capabilities',
  models: [],
  account: {},
  commands: [command],
});
function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'cc-desk-tunnel-queries-'));
  const store = new SessionStore(directory);
  t.after(() => {
    if (store.database.isOpen) store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return store;
}

// Count the actual JSON lookups, leaving the extraction to SQLite on another connection.
function extractions(t: TestContext, store: SessionStore) {
  const reader = new DatabaseSync(':memory:');
  t.after(() => reader.close());
  const extract = reader.prepare('SELECT json_extract(?, ?) AS value');
  let count = 0;
  store.database.function('json_extract', (record, path) => {
    count++;
    return extract.get(record, path)!.value;
  });
  return () => count;
}

test('metrics and cache-turn lookups reuse only the latest matching snapshot, including misses', (t) => {
  const store = fixture(t);
  const a = store.create(randomUUID(), 'a', '/one', desktop).id;
  const b = store.create(randomUUID(), 'b', '/two', desktop).id;
  const count = extractions(t, store);
  const text = { type: 'text.delta' as const, messageId: randomUUID(), text: 'no readings' };
  store.append(a, randomUUID(), text);
  assert.equal(store.lastMetrics(a), null);
  assert.equal(store.lastCachedTurn(a), null);
  const initial = count();
  store.append(a, randomUUID(), text);
  assert.equal(store.lastMetrics(a), null);
  assert.equal(store.lastCachedTurn(a), null);
  assert.equal(count(), initial);
  const metrics = {
    type: 'native.metrics' as const,
    context: null,
    usage: null,
    cacheTtl: '5m' as const,
  };
  store.append(a, randomUUID(), metrics);
  assert.deepEqual(store.lastMetrics(a), metrics);
  assert.deepEqual(store.lastCachedTurn(a)?.metrics, metrics);
  const next = count();
  store.append(a, randomUUID(), text);
  assert.deepEqual(store.lastMetrics(a), metrics);
  assert.deepEqual(store.lastCachedTurn(a)?.metrics, metrics);
  assert.equal(count(), next);
  store.append(a, randomUUID(), { type: 'native.compact', trigger: 'auto', previousTokens: null });
  assert.equal(store.lastCachedTurn(a), null);
  assert.deepEqual(store.lastMetrics(a), metrics);
  assert.equal(store.lastMetrics(b), null);
  assert.deepEqual(store.lastMetrics(a), metrics);
  const other = new DatabaseSync(join(store.directory, 'sessions.sqlite'));
  try {
    other.prepare('DELETE FROM events WHERE session_id = ?').run(a);
  } finally {
    other.close();
  }
  assert.equal(store.lastMetrics(a), null);
  store.append(b, randomUUID(), metrics);
  assert.deepEqual(store.lastMetrics(b), metrics);
  store.delete(b);
  assert.equal(store.lastMetrics(b), null);
});

test('stable registration leaves the directory unchanged and reuses both device checks', (t) => {
  const store = fixture(t);
  store.create(randomUUID(), 'one', '/one', desktop);
  store.register(laptop, '/project-only');
  store.equip(desktop.id, ['pwsh', 'bash']);
  store.prefer(desktop.id, 'bash');
  const count = extractions(t, store);
  const changes = store.database.prepare('SELECT total_changes() AS n');
  const before = changes.get()!.n;
  const register = () => {
    assert.deepEqual(store.named(desktop), []);
    assert.equal(store.hasDevice(laptop.id), false);
    store.equip(desktop.id, ['pwsh', 'bash']);
  };
  register();
  const first = count();
  assert.ok(first > 0);
  register();
  assert.equal(count(), first);
  assert.equal(changes.get()!.n, before);
  assert.equal(store.execution(desktop.id, 'win32').shell, 'bash');
  store.equip(desktop.id, ['pwsh']);
  assert.equal(store.execution(desktop.id, 'win32').shell, undefined);
  const session = store.create(randomUUID(), 'two', '/two', laptop);
  assert.equal(store.hasDevice(laptop.id), true);
  store.delete(session.id);
  assert.equal(store.hasDevice(laptop.id), false);
});

test('renaming a device updates only changed members in list order and rolls back as a unit', (t) => {
  const store = fixture(t);
  const renamed = { ...desktop, name: '新设备' };
  const a = store.create(randomUUID(), 'one', '/one', desktop);
  const b = store.create(randomUUID(), 'two', '/one', desktop);
  store.create(randomUUID(), 'already', '/three', renamed);
  store.create(randomUUID(), 'other', '/four', laptop);
  store.append(
    b.id,
    randomUUID(),
    { type: 'text.delta', messageId: randomUUID(), text: 'ok' },
    '2099-01-01T00:00:00.000Z',
  );
  store.get(a.id);
  const projects = store.projects();
  store.database.exec(`CREATE TEMP TRIGGER interrupted BEFORE UPDATE ON sessions
    WHEN OLD.id = '${a.id}' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  assert.throws(() => store.named(renamed), /interrupted/);
  assert.deepEqual(store.projects(), projects);
  assert.deepEqual(store.get(b.id).session.device, desktop);
  store.database.exec('DROP TRIGGER interrupted; BEGIN');
  assert.deepEqual(
    store.named(renamed).map((s) => s.id),
    [b.id, a.id],
  );
  assert.deepEqual(store.get(b.id).session.device, renamed);
  store.database.exec('ROLLBACK');
  assert.deepEqual(store.get(b.id).session.device, desktop);
  assert.deepEqual(
    store.named(renamed).map((s) => s.id),
    [b.id, a.id],
  );
  assert.deepEqual(store.get(b.id).session.device, renamed);
  assert.deepEqual(store.named(renamed), []);
  assert.deepEqual(
    store.projects().map((p) => p.device),
    [renamed, renamed, laptop],
  );
});

test('a confirmed capability miss and hit both survive plain appends and session creation', (t) => {
  const store = fixture(t);
  const { id } = store.create(randomUUID(), 'source', '/one', desktop);
  const count = extractions(t, store);
  const append = () =>
    store.append(id, randomUUID(), { type: 'text.delta', messageId: randomUUID(), text: 'ok' });
  for (let i = 0; i < 32; i++) append();
  assert.equal(store.latestCapabilities(), null);
  assert.equal(count(), 32);
  const offer = capabilities('first');
  for (const expected of [null, offer]) {
    if (expected) {
      store.append(id, randomUUID(), offer);
      store.latestCapabilities()!.commands.push('caller-only');
    }
    const before = count();
    for (let i = 0; i < 4; i++) {
      store.create(randomUUID(), 'new', '/one', desktop);
      store.createOnServer(randomUUID(), 'plain', laptop);
      append();
      assert.deepEqual(store.latestCapabilities(), expected);
    }
    assert.equal(count(), before);
  }
});

test('latest capabilities follow insertion order through a fork, deletion, rollback and reopen', (t) => {
  const store = fixture(t);
  const { id } = store.create(randomUUID(), 'source', '/one', desktop);
  const first = capabilities('first');
  const second = capabilities('second');
  store.append(id, randomUUID(), first);
  store.append(id, randomUUID(), second);
  assert.deepEqual(store.latestCapabilities(), second);
  const copy = store.fork(randomUUID(), id, randomUUID(), 'copy', false, { device: laptop }, 2);
  assert.deepEqual(store.latestCapabilities(), first);
  store.delete(copy.id);
  assert.deepEqual(store.latestCapabilities(), second);
  store.database.exec('BEGIN; DELETE FROM events WHERE sequence = 2');
  assert.deepEqual(store.latestCapabilities(), first);
  store.database.exec('ROLLBACK');
  assert.deepEqual(store.latestCapabilities(), second);
  store.database.exec(`CREATE TEMP TRIGGER interrupted BEFORE UPDATE ON sessions
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  assert.throws(() => store.append(id, randomUUID(), first), /interrupted/);
  assert.deepEqual(store.latestCapabilities(), second);
  store.close();
  const reopened = new SessionStore(store.directory);
  try {
    assert.deepEqual(reopened.latestCapabilities(), second);
    reopened.delete(id);
    assert.equal(reopened.latestCapabilities(), null);
  } finally {
    reopened.close();
  }
});

test('raw writes and commits on another connection invalidate cached answers', (t) => {
  const store = fixture(t);
  const { id } = store.create(randomUUID(), 'source', '/one', desktop);
  const first = capabilities('first');
  const second = capabilities('second');
  const event = store.append(id, randomUUID(), first);
  assert.deepEqual(store.latestCapabilities(), first);
  store.database
    .prepare('UPDATE events SET data = ?')
    .run(JSON.stringify({ ...event, payload: second }));
  assert.deepEqual(store.latestCapabilities(), second);
  assert.equal(store.hasDevice(desktop.id), true);
  const other = new DatabaseSync(join(store.directory, 'sessions.sqlite'));
  try {
    other.exec(
      "DELETE FROM events; UPDATE sessions SET metadata = json_remove(metadata, '$.device')",
    );
    assert.equal(store.latestCapabilities(), null);
    assert.equal(store.hasDevice(desktop.id), false);
  } finally {
    other.close();
  }
});

test('queue summaries follow commits across connections, rollbacks, retries, device names and forks', (t) => {
  const store = fixture(t);
  const request = randomUUID();
  const create = () => store.create(request, 'source', '/one', desktop);
  const { id } = create();
  const empty = store.directoryId();
  assert.deepEqual(store.queue(id).items, []);
  const queue = { paused: false, items: [{ id: randomUUID(), text: 'a draft' }] };
  store.saveQueue(id, queue);
  const pending = store.directoryId();
  assert.notEqual(pending, empty);
  store.queue(id).items.pop();
  assert.deepEqual(store.queue(id), queue);
  store.database.exec('BEGIN');
  store.saveQueue(id, { paused: false, items: [] });
  assert.equal(store.get(id).session.queued, undefined);
  assert.equal(store.directoryId(), undefined);
  store.database.exec('ROLLBACK');
  assert.deepEqual(store.queue(id), queue);
  const before = store.directoryId();
  const other = new DatabaseSync(join(store.directory, 'sessions.sqlite'));
  try {
    other
      .prepare('UPDATE queues SET data = ? WHERE session_id = ?')
      .run(JSON.stringify({ ...queue, paused: true }), id);
  } finally {
    other.close();
  }
  assert.equal(store.queue(id).paused, true);
  assert.notEqual(store.directoryId(), before);
  const summary = { count: 1, paused: true };
  assert.deepEqual(store.get(id).session.queued, summary);
  assert.deepEqual(create().queued, summary);
  assert.deepEqual(store.named({ ...desktop, name: 'renamed' })[0].queued, summary);
  assert.deepEqual(store.list()[0].queued, summary);
  const copy = store.fork(randomUUID(), id, randomUUID(), 'copy', false, { device: desktop });
  assert.equal(copy.queued, undefined);
  assert.deepEqual(store.queue(copy.id).items, []);
  assert.equal(
    store.database
      .prepare("SELECT 1 FROM sessions WHERE json_type(metadata, '$.queued') IS NOT NULL")
      .get(),
    undefined,
  );
});

test('a failed move rolls back shared memory and cached references in unrelated sessions', (t) => {
  const store = fixture(t);
  const project = store.create(randomUUID(), 'source', '/one', desktop);
  const other = store.create(randomUUID(), 'other', '/two', laptop);
  const selected = store.sessionMemory(other.id, { deviceId: desktop.id, path: '/one' });
  const memory = store.memoryOf(selected);
  const before = store.projects();
  store.database.exec(`CREATE TEMP TRIGGER interrupt_move BEFORE UPDATE ON sessions
    WHEN OLD.id = '${project.id}' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  assert.throws(() => store.moveProject('/one', '/new', desktop), /interrupted/);
  assert.deepEqual(store.projects(), before);
  assert.deepEqual(store.get(other.id).session, selected);
  assert.deepEqual(store.memoryOf(store.get(other.id).session), memory);
  store.database.exec('DROP TRIGGER interrupt_move');
  store.moveProject('/one', '/new', desktop);
  assert.deepEqual(store.get(other.id).session.memory, { device: desktop.id, path: '/new' });
  assert.deepEqual(store.memoryOf(store.get(other.id).session), memory);
});

test('the directory changes when a visible shared memory crosses its index limit outside SQLite', (t) => {
  const store = fixture(t);
  const session = store.create(randomUUID(), 'source', '/one', desktop);
  store.register(laptop, '/two');
  store.linkMemory(desktop.id, '/one', { deviceId: laptop.id, path: '/two' });
  const index = join(store.memoryOf(session)!.directory, 'MEMORY.md');
  const before = store.directoryId();
  writeFileSync(index, 'small');
  assert.equal(store.directoryId(), before);
  writeFileSync(index, 'x'.repeat(26000));
  const full = store.directoryId();
  assert.notEqual(full, before);
  assert.equal(store.directoryId(), full);
  assert.ok(store.projects().every((project) => project.memory?.overfull));
  writeFileSync(index, 'small again');
  assert.notEqual(store.directoryId(), full);
});

test('project moves report each member and external memory selection once in its final state', (t) => {
  const store = fixture(t);
  const first = store.create(randomUUID(), 'first', '/one', desktop);
  const both = store.create(randomUUID(), 'both', '/two', laptop);
  const outside = store.create(randomUUID(), 'outside', '/two', laptop);
  store.create(randomUUID(), 'unrelated', '/one', laptop);
  for (const { id } of [both, outside])
    store.sessionMemory(id, { deviceId: desktop.id, path: '/one' });
  store.move(both.id, '/one', desktop);
  const members = store.list().filter(({ id }) => id === first.id || id === both.id);
  const changed = store.moveProject('/one', '/new', desktop);
  assert.deepEqual(
    changed,
    [...members, outside].map(({ id }) => store.get(id).session),
  );
  for (const { id } of [both, outside])
    assert.deepEqual(store.get(id).session.memory, { device: desktop.id, path: '/new' });
  assert.equal(store.get(both.id).session.projectPath, '/new');
  assert.equal(store.get(outside.id).session.projectPath, '/two');
});
