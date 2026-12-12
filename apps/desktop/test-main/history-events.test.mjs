import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createI18n } from '@cc-desk-tunnel/i18n';
import { mergeEvents, shownEvents } from '../src/historyEvents.ts';
import { conversation, conversationReader } from '../src/transcript.ts';
import { t } from '../src/i18n.ts';

const event = (sequence, payload, runId = 'run') => ({
  sessionId: 'session',
  runId,
  sequence,
  createdAt: new Date(sequence * 1000).toISOString(),
  payload,
});
const ask = (messageId, continued = false) => ({
  type: 'message.user',
  text: 'question',
  messageId,
  continued,
});
const reply = (text, messageId = 'answer') => ({ type: 'text.delta', text, messageId });
const done = { type: 'run.status', status: 'completed' };
const old = [event(1, ask('a'), 'old'), event(2, reply('A', 'A'), 'old'), event(3, done, 'old')];

test('ordered append, prepend and replay match last-write-wins ordering without mutating history', () => {
  let actual = [];
  const expected = new Map();
  for (const numbers of [[4, 5], [7, 8], [1, 2, 3], [6], [10, 9], [1, 8, 8, 10], [], [12, 12]]) {
    const batch = numbers.map((n, i) => event(n, reply(`${n}:${i}`)));
    for (const entry of batch) expected.set(entry.sequence, entry);
    actual = mergeEvents(Object.freeze(actual), Object.freeze(batch));
    assert.deepEqual(
      actual,
      [...expected.values()].sort((a, b) => a.sequence - b.sequence),
    );
    for (const entry of actual) assert.equal(entry, expected.get(entry.sequence));
  }
  assert.equal(shownEvents(actual), actual);
  const live = event(0, reply('unfinished'));
  assert.equal(shownEvents(actual, live).at(-1).sequence, 13);
  assert.equal(live.sequence, 0);
});

// Compare each update against a fresh projection and verify that a previous React snapshot
// is still intact after all later changes. The first turn should be shared on a safe update.
function compare(events, fragments, translate = t) {
  const read = conversationReader(events, translate);
  const frames = fragments.map((live) => {
    const actual = read(live);
    const expected = conversation(shownEvents(events, live), translate);
    assert.deepEqual(actual, expected);
    return { actual, expected };
  });
  for (const { actual, expected } of frames) assert.deepEqual(actual, expected);
  return frames.map(({ actual }) => actual);
}

test('stream updates reuse a completed prefix while continued messages and reports stay grouped', () => {
  const stats = (messageId, outputTokens) => ({
    type: 'turn.stats',
    messageId,
    requests: 1,
    inputTokens: 3,
    outputTokens,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    modelMs: 40,
    partial: false,
  });
  const earlier = [
    ...old,
    event(4, ask('b')),
    event(5, reply('B')),
    event(6, { type: 'run.status', status: 'cancelled' }),
    event(7, stats('b', 2)),
  ];
  const tail = [event(8, ask('resume', true), 'next'), event(9, reply('C', 'C'), 'next')];
  const live = ['1', '12', '123'].map((text) => event(0, reply(text, 'C'), 'next'));
  assert.equal(compare(tail, live)[0][0].question.continued, true);
  const joined = mergeEvents(tail, earlier);
  const [first, second] = compare(joined, live);
  assert.equal(first[0], second[0]);
  assert.deepEqual(second.at(-1).continuations, ['resume']);
  assert.equal(second.at(-1).pausedMs, 2000);
  assert.equal(second.at(-1).steps.at(-1).text, 'C12');
  const reports = [event(11, stats('resume', 5)), event(10, stats('b', 7))];
  const [updated] = compare(mergeEvents(joined, reports), live);
  assert.equal(updated.at(-1).stats.outputTokens, 12);
  assert.equal(first.at(-1).stats.outputTokens, 2);
  const [english] = compare(joined, live, createI18n('en').t);
  assert.notEqual(english.at(-1).steps[1].text, first.at(-1).steps[1].text);
});

test('empty thinking, changed message, run, timestamp and older targets replay correctly', () => {
  const events = [...old, event(4, ask('b')), event(5, reply('existing'))];
  const thinking = (text) => event(0, { type: 'thinking.delta', text, messageId: 'think' });
  const frames = compare(events, [
    thinking('x'),
    thinking('xyz'),
    thinking(''),
    thinking('y'),
    event(0, reply('changed')),
    event(0, reply('older', 'A')),
    event(0, reply('older again', 'A')),
    event(0, reply('new', 'z')),
    event(0, reply('newer', 'z'), 'next'),
    event(20, reply('later', 'z'), 'next'),
    undefined,
  ]);
  assert.equal(frames[0][0], frames[1][0]);
  assert.equal(frames[5][0].answer.text, 'Aolder');
  assert.equal(frames.at(-1).at(-1).steps.at(-1).text, 'existing');
});

test('tool input from {}, output stream changes, and plans preserve recorded text and state', () => {
  for (const name of ['Bash', 'ExitPlanMode']) {
    const toolId = 'tool';
    const events = [
      ...old,
      event(4, ask('b')),
      event(5, { type: 'tool.requested', name, toolId, input: '{}' }),
      event(6, { type: 'tool.output', toolId, stream: 'stdout', text: 'prefix' }),
    ];
    const input = (text) => event(0, { type: 'tool.input.delta', toolId, text });
    const output = (text, stream = 'stdout') =>
      event(0, { type: 'tool.output', toolId, stream, text });
    const frames = compare(events, [
      input('{'),
      input('{"plan":"x"}'),
      output('A'),
      output('AB'),
      output('x', 'stderr'),
      output('xy', 'stderr'),
      event(0, { type: 'tool.output', toolId: 'missing', stream: 'stdout', text: 'ignored' }),
    ]);
    assert.equal(frames[0][0], frames[1][0]);
    assert.equal(frames[2][0], frames[3][0]);
    assert.equal(frames[4][0], frames[5][0]);
  }
});

test('joined questions and terminal turns keep their own boundaries during a stream', () => {
  for (const surface of ['terminal', 'chat']) {
    const events = [
      ...old,
      event(4, { type: 'run.status', status: 'running', surface }),
      event(5, ask('b')),
      event(6, reply('B', 'B')),
      event(7, ask('c')),
    ];
    const [first, second] = compare(events, [event(0, reply('C')), event(0, reply('CC'))]);
    assert.equal(first[1], second[1]);
    assert.equal(second[2].joined, surface === 'chat');
  }
});

test('repeated stops close each follow-up at its own last stop and late reports keep their target', () => {
  const status = (sequence, waiting) =>
    event(sequence, { type: 'run.status', status: 'running', waiting });
  const report = (sequence, messageId) =>
    event(sequence, { type: 'turn.stats', messageId, requests: sequence });
  const events = [
    event(1, ask('a')),
    status(2, 'background'),
    status(3),
    status(4, 'background'),
    status(5),
    event(6, ask('b')),
    report(7, 'a'),
    status(8, 'background'),
    status(9),
    event(10, ask('c')),
    report(11, 'a'),
    report(12, 'b'),
  ];
  const [a, b, c] = conversation(events, t);
  assert.equal(a.endedAt, events[3].createdAt);
  assert.equal(b.endedAt, events[7].createdAt);
  assert.equal(a.stats, events[10].payload);
  assert.equal(b.stats, events[11].payload);
  assert.equal(c.endedAt, undefined);
  assert.equal('stats' in c, false);
});
