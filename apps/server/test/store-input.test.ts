import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { EventPayload } from '@cc-desk-tunnel/protocol';
import { nativeInputText, SessionStore } from '../src/store.ts';

test('an input failing at COMMIT keeps its one-time notice and the cached session intact', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cc-desk-tunnel-input-'));
  const store = new SessionStore(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const device = { id: randomUUID(), name: 'workstation' };
  const server = randomUUID();
  const { id } = store.create(randomUUID(), 'test', 'D:\\before', device);
  store.promptValues(id);
  store.move(id, 'D:\\after', device);
  const before = store.snapshot(id);
  const runId = randomUUID();
  const messageId = randomUUID();
  const connectionId = randomUUID();
  const input: EventPayload[] = [
    { type: 'message.user', messageId, text: 'hello', scenario: 'chat' },
    { type: 'run.status', status: 'running', connectionId },
    { type: 'message.delivery', messageId, status: 'submitted' },
  ];
  // Fail after all inserts and the metadata update, including the in-memory cache write.
  store.database.exec(`
    CREATE TEMP TABLE allowed (id INTEGER PRIMARY KEY);
    CREATE TEMP TABLE deferred_check (id INTEGER REFERENCES allowed(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TEMP TRIGGER reject_input AFTER UPDATE ON sessions
    BEGIN INSERT INTO deferred_check VALUES (1); END;
  `);
  const submit = () => store.appendBatch(id, runId, input, { noticeFor: server });
  assert.throws(submit, /FOREIGN KEY/);
  assert.equal(store.database.isTransaction, false);
  assert.deepEqual(store.snapshot(id), before);
  assert.equal(store.userMessage(id, messageId), undefined);

  store.database.exec('DROP TRIGGER reject_input');
  const { events, notice } = submit();
  assert.match(notice, /after.*before/);
  assert.equal(store.notice(id, server), '');
  assert.deepEqual(
    events.map((event) => event.sequence),
    [1, 2, 3],
  );
  assert.deepEqual(
    events.map((event) => event.payload),
    input,
  );
  assert.deepEqual(store.snapshot(id).events, events);
  assert.deepEqual(store.get(id).session.activeRun, { id: runId, status: 'running', connectionId });
});

test('a queued slash command is consumed with its event and leaves the next notice pending', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cc-desk-tunnel-queued-input-'));
  const store = new SessionStore(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const device = { id: randomUUID(), name: 'workstation' };
  const server = randomUUID();
  const { id } = store.create(randomUUID(), 'test', 'D:\\before', device);
  store.promptValues(id);
  store.move(id, 'D:\\after', device);
  const compact = { id: randomUUID(), compact: true as const };
  const follow = { id: randomUUID(), text: 'continue' };
  const queue = { paused: false, items: [compact, follow] };
  store.saveQueue(id, queue);
  const run = randomUUID();
  const send = (messageId: string, text: string, queued?: string) =>
    store.appendBatch(id, run, [{ type: 'message.user', messageId, text, scenario: 'chat' }], {
      noticeFor: server,
      queued,
    });
  // An event cannot be inserted unless removal is already visible in this very transaction.
  store.database.exec(`CREATE TEMP TRIGGER check_draft BEFORE INSERT ON events
    WHEN (SELECT json_array_length(data, '$.items') FROM queues) <> 1
    BEGIN SELECT RAISE(ABORT, 'queue not consumed'); END;
    CREATE TEMP TRIGGER reject_input AFTER UPDATE ON sessions
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END;`);
  const submit = () => send(compact.id, '  /compact', compact.id);
  assert.equal(nativeInputText('  /compact'), '/compact');
  assert.equal(nativeInputText('  /path/to/file'), '  /path/to/file');
  assert.throws(submit, /interrupted/);
  assert.deepEqual(store.queue(id), queue);
  assert.deepEqual(store.snapshot(id).events, []);
  store.database.exec('DROP TRIGGER reject_input');
  assert.equal(submit().notice, '');
  assert.deepEqual(store.queue(id), { paused: false, items: [follow] });
  // Direct user sends must not eat a draft merely because a request ID was reused.
  assert.match(send(follow.id, 'different text').notice, /after.*before/);
  assert.deepEqual(store.queue(id), { paused: false, items: [follow] });
  assert.equal(store.notice(id, server), '');
});
