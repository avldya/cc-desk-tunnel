import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { EventPayload } from '@cc-desk-tunnel/protocol';
import { SessionStore } from '../src/store.ts';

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
