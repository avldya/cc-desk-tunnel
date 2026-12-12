import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sessionSchema, type ServerMessage } from '@cc-desk-tunnel/protocol';
import { HistoryDelivery } from '../src/history-delivery.ts';

test('history bounds the in-flight window and preserves escaped text and Unicode exactly', async () => {
  const messages: ServerMessage[] = [];
  const delivery = new HistoryDelivery((message) => messages.push(message));
  const requestId = randomUUID(),
    sessionId = randomUUID();
  const original: ServerMessage[] = [
    {
      type: 'session.fragment',
      sessionId,
      runId: randomUUID(),
      payload: { type: 'text.delta', messageId: randomUUID(), text: '中文🙂\n"\\'.repeat(30000) },
    },
  ];
  const done = delivery.deliver(requestId, sessionId, original);
  assert.equal(messages.length, 4);
  delivery.next(randomUUID());
  assert.equal(messages.length, 4);
  const parts: string[] = [];
  for (let i = 0; i < messages.length; i++) {
    const part = messages[i];
    assert.equal(part.type, 'session.history.part');
    if (part.type !== 'session.history.part') throw Error('part expected');
    assert.ok(Buffer.byteLength(JSON.stringify(part)) < 200 * 1024);
    parts.push(part.data);
    delivery.next(requestId);
  }
  await done;
  assert.deepEqual(JSON.parse(parts.join('')), original);
});

test('replacing or abandoning a page releases it; late acknowledgments do not advance its replacement', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const messages: ServerMessage[] = [];
  const delivery = new HistoryDelivery((message) => messages.push(message));
  const sessionId = randomUUID(),
    first = randomUUID(),
    second = randomUUID();
  const page: ServerMessage[] = [
    {
      type: 'session.fragment',
      sessionId,
      runId: randomUUID(),
      payload: { type: 'text.delta', messageId: randomUUID(), text: 'x'.repeat(300000) },
    },
  ];
  const old = delivery.deliver(first, sessionId, page).catch((error) => error);
  const next = delivery.deliver(second, sessionId, page).catch((error) => error);
  assert.equal((await old).code, 'history_cancelled');
  delivery.next(first);
  assert.equal(messages.length, 8);
  t.mock.timers.tick(20000);
  delivery.next(second);
  t.mock.timers.tick(20000);
  assert.equal(messages.length, 9);
  t.mock.timers.tick(10001);
  assert.equal((await next).code, 'history_stalled');
  delivery.next(second);
  assert.equal(messages.length, 9);
});

test('a slow reader only encodes its window of a large run and receives the captured fragment last', async () => {
  const sessionId = randomUUID(),
    requestId = randomUUID(),
    runId = randomUUID(),
    createdAt = new Date().toISOString();
  let encoded = 0;
  const text = '中文🙂\n"\\'.repeat(1100);
  const page: ServerMessage[] = [
    {
      type: 'session.snapshot',
      requestId,
      session: sessionSchema.parse({
        id: sessionId,
        title: 'Project',
        projectPath: '.',
        createdAt,
        updatedAt: createdAt,
        activeRun: null,
      }),
      mode: 'replace',
      reset: true,
      firstSequence: 1,
      lastSequence: 100,
      hasEarlier: false,
      events: Array.from({ length: 100 }, (_, i) => ({
        sessionId,
        runId,
        createdAt,
        sequence: i + 1,
        payload: {
          type: 'text.delta' as const,
          messageId: randomUUID(),
          get text() {
            encoded++;
            return text;
          },
        },
      })),
    },
    {
      type: 'session.fragment',
      sessionId,
      runId,
      payload: { type: 'text.delta', messageId: randomUUID(), text: 'unfinished' },
    },
  ];
  const sent: string[] = [];
  const delivery = new HistoryDelivery((part) => {
    assert.equal(part.type, 'session.history.part');
    assert.ok(part.data.length > 0 && part.data.length <= 32 * 1024);
    sent.push(part.data);
  });
  const cancelled = delivery.deliver(requestId, sessionId, page);
  assert.equal(sent.length, 4);
  assert.ok(encoded > 0 && encoded < 15);
  const beforeCancel = encoded;
  delivery.cancel(requestId);
  await assert.rejects(cancelled, { code: 'history_cancelled' });
  delivery.next(requestId);
  assert.equal(encoded, beforeCancel);
  sent.length = 0;
  encoded = 0;
  const done = delivery.deliver(requestId, sessionId, page);
  for (let i = 0; i < sent.length; i++) {
    assert.ok(sent.length - i <= 4);
    delivery.next(requestId);
  }
  await done;
  assert.equal(encoded, 100);
  assert.deepEqual(JSON.parse(sent.join('')), page);
});

test('exactly full parts need no empty trailer and completion waits for the final acknowledgment', async () => {
  const sessionId = randomUUID(),
    requestId = randomUUID();
  const payload = { type: 'text.delta' as const, messageId: randomUUID(), text: '' };
  const page: ServerMessage[] = [
    { type: 'session.fragment', sessionId, runId: randomUUID(), payload },
  ];
  const messages: ServerMessage[] = [];
  const delivery = new HistoryDelivery((part) => messages.push(part));
  payload.text = 'a'.repeat(32768 - JSON.stringify(page).length);
  await delivery.deliver(requestId, sessionId, page);
  assert.deepEqual(messages, page);
  messages.length = 0;
  payload.text += 'b'.repeat(32768);
  let completed = false;
  const done = delivery.deliver(requestId, sessionId, page).then(() => (completed = true));
  assert.deepEqual(
    messages.map((part) => part.type === 'session.history.part' && [part.data.length, part.last]),
    [
      [32768, false],
      [32768, true],
    ],
  );
  delivery.next(requestId);
  await Promise.resolve();
  assert.equal(completed, false);
  delivery.next(requestId);
  await done;
});

test('a cancelled or failed send stops the window and cannot stall its successor', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sessionId = randomUUID(),
    requestId = randomUUID();
  const page: ServerMessage[] = [
    {
      type: 'session.fragment',
      sessionId,
      runId: randomUUID(),
      payload: { type: 'text.delta', messageId: randomUUID(), text: 'z'.repeat(300000) },
    },
  ];
  let count = 0;
  const delivery = new HistoryDelivery((part) => {
    assert.equal(part.type, 'session.history.part');
    count++;
    if (count === 1) delivery.cancel(part.requestId);
    if (count === 6) throw new Error('send failed');
    if (count > 6) delivery.next(part.requestId);
  });
  await assert.rejects(delivery.deliver(requestId, sessionId, page), { code: 'history_cancelled' });
  assert.equal(count, 1);
  const failed = delivery.deliver(requestId, sessionId, page);
  delivery.next(requestId);
  await assert.rejects(failed, /send failed/);
  delivery.next(requestId);
  assert.equal(count, 6);
  await delivery.deliver(randomUUID(), sessionId, page);
  t.mock.timers.tick(30001);
  assert.equal(count, 16);
});
