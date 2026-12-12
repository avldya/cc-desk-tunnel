import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fragmentTypes, tasksOf } from '@cc-desk-tunnel/protocol';
import { sessionDetails } from '../src/sessionDetails.ts';

const details = (payloads) => sessionDetails(payloads.map((payload) => ({ payload })));

test('the latest native state wins and each report refreshes the figures, even for an earlier turn', () => {
  const session = { type: 'native.session', nativeSessionId: 'second' };
  const capabilities = { type: 'native.capabilities', commands: ['plan'] };
  const metrics = { type: 'native.metrics', context: null, usage: null };
  const stopped = { type: 'run.status', status: 'cancelled', surface: 'terminal' };
  const report = { type: 'turn.stats', messageId: 'first' };
  const previous = [
    { ...session, nativeSessionId: 'first' },
    { ...capabilities, commands: [] },
    { ...metrics, cacheTtl: '1h' },
    { type: 'native.context', persisted: true },
    { type: 'run.status', status: 'completed' },
    report,
  ];
  const recent = [
    session,
    capabilities,
    metrics,
    { type: 'native.context', persisted: false },
    stopped,
  ];
  assert.equal(details(previous).canCompact, true);
  assert.deepEqual(details([...previous, ...recent, report, { type: 'turn.stats' }]), {
    nativeSession: session,
    capabilities,
    metrics,
    lastStatus: stopped,
    canCompact: false,
    turnReports: 3,
    tasks: [],
  });
  assert.deepEqual(details([]), {
    nativeSession: null,
    capabilities: null,
    metrics: null,
    lastStatus: undefined,
    canCompact: false,
    turnReports: 0,
    tasks: [],
  });
});

test('the checklist follows the recorded calls across pages and ignores unfinished fragments', () => {
  const request = { type: 'tool.requested', name: 'TaskCreate', toolId: 'call', input: '{}' };
  const input = { type: 'tool.input', toolId: 'call', input: '{"subject":"check"}' };
  const result = { type: 'tool.result', toolId: 'call', status: 'completed', output: 'Task #7' };
  const page = [input, result];
  assert.deepEqual(details(page).tasks, []);
  const recorded = [request, ...page];
  const expected = details(recorded);
  assert.deepEqual(expected.tasks, tasksOf(recorded));
  assert.equal(expected.tasks[0].id, '7');
  for (const type of fragmentTypes) {
    const live = { type, messageId: 'message', toolId: 'call', text: 'partial' };
    assert.deepEqual(details([...recorded, live]), expected);
  }
});
