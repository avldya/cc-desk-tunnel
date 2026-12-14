import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProxyClient } from '../src/client.ts';
import { watchRuns } from '../src/notifications.ts';

test('fragments skip the unchanged directory and reconnecting establishes a fresh baseline', () => {
  const client = new ProxyClient();
  const changes = [];
  const stop = watchRuns(client, (session, before) => {
    changes.push([session.id, before?.status, session.activeRun?.status]);
  });
  let reads = 0;
  const sessions = [
    {
      id: 'chat',
      get activeRun() {
        reads++;
        return { id: 'run', status: 'running' };
      },
    },
    { id: 'terminal', activeRun: { id: 'shell', surface: 'terminal', status: 'running' } },
  ];
  client.update({ status: 'connected', sessions });
  const initial = reads;
  assert.ok(initial > 0);
  for (let i = 0; i < 100; i++) client.update({ live: {}, progress: {} });
  assert.equal(reads, initial);
  client.update({ status: 'reconnecting' });
  client.update({ status: 'connected', sessions });
  client.update({
    sessions: [
      { id: 'terminal', activeRun: null },
      { id: 'chat', activeRun: { id: 'run', status: 'awaiting_approval' } },
    ],
  });
  client.update({ sessions: [{ id: 'chat', activeRun: null }] });
  client.update({ status: 'disconnected' });
  client.update({ status: 'connected', sessions });
  stop();
  client.update({ sessions: [{ id: 'chat', activeRun: null }] });
  assert.deepEqual(changes, [
    ['chat', 'running', 'awaiting_approval'],
    ['chat', 'awaiting_approval', undefined],
  ]);
});
