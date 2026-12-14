import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { serverMessageSchema, type ServerMessage } from '@cc-desk-tunnel/protocol';
import { send } from '../src/control-output.ts';

const sessionId = randomUUID();
const runId = randomUUID();
const messageId = randomUUID();
const fragment = (text: string) => ({
  type: 'session.fragment' as const,
  sessionId,
  runId,
  payload: { type: 'text.delta' as const, messageId, text },
});
function endpoint(bufferedAmount: number) {
  const sent: ServerMessage[] = [];
  const socket = {
    readyState: WebSocket.OPEN,
    bufferedAmount,
    send(text: string) {
      sent.push(serverMessageSchema.parse(JSON.parse(text)));
    },
  };
  const peer = { socket: socket as unknown as WebSocket };
  return { sent, socket, peer };
}

test('a slow viewer combines only contiguous fragments and cannot change another viewer’s stream', () => {
  const slow = endpoint(512 * 1024);
  const fast = endpoint(0);
  const boundary = { type: 'devices' as const, devices: [] };
  for (const f of [fragment('甲'), fragment('🤖'), fragment('乙')]) {
    send(slow.peer, f);
    send(fast.peer, f);
  }
  assert.deepEqual(fast.sent, [fragment('甲'), fragment('🤖'), fragment('乙')]);
  assert.deepEqual(slow.sent, []);
  send(slow.peer, boundary);
  assert.deepEqual(slow.sent, [fragment('甲🤖乙'), boundary]);
});
test('a failed socket cannot prevent the next subscriber receiving a committed event', () => {
  const broken = endpoint(0);
  const fast = endpoint(0);
  let ended = false;
  Object.assign(broken.socket, {
    send() {
      throw new Error('closed transport');
    },
    terminate() {
      ended = true;
    },
  });
  const data = { type: 'devices' as const, devices: [] };
  for (const { peer } of [broken, fast]) send(peer, data);
  assert.ok(ended);
  assert.deepEqual(fast.sent, [data]);
});

test('a pending fragment respects identities, stream boundaries and the maximum batch', () => {
  const { peer, sent } = endpoint(512 * 1024);
  const next = { ...fragment('next'), runId: randomUUID() };
  const out = {
    ...fragment(''),
    payload: {
      type: 'tool.output' as const,
      toolId: 'one',
      stream: 'stdout' as const,
      text: 'out',
    },
  };
  const err = { ...out, payload: { ...out.payload, stream: 'stderr' as const, text: 'err' } };
  const all = [
    fragment('a'.repeat(16384)),
    fragment('b'),
    next,
    out,
    err,
    { type: 'devices' as const, devices: [] },
  ];
  for (const message of all) send(peer, message);
  assert.deepEqual(sent, all);
});
test('the trailing fragment goes out without needing another message and never after close', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = endpoint(512 * 1024);
  const b = endpoint(512 * 1024);
  send(a.peer, fragment('end'));
  send(b.peer, fragment('end'));
  Object.assign(b.socket, { readyState: WebSocket.CLOSED });
  t.mock.timers.tick(32);
  assert.deepEqual(a.sent, [fragment('end')]);
  assert.deepEqual(b.sent, []);
});
