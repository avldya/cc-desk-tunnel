import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, serverMessageSchema } from '@cc-desk-tunnel/protocol';
import type { EventPayload, MessageQueue, SessionEvent } from '@cc-desk-tunnel/protocol';
import { quotas, type ClaudeOptions, type ClaudeRun } from '../src/claude.ts';
import { API_KEY_VARIABLE } from '../src/credentials.ts';
import { ServiceEvents } from '../src/service-events.ts';
import { SessionStore } from '../src/store.ts';
import { defaultCertificate } from './fixtures/web-certificates.ts';

// Keep the native adapter at the input boundary: the test takes messages from the real SDK
// stream one at a time, without starting a CLI, model or execution channel on any platform.
export * from '../src/claude.ts';
const runs: ClaudeRun[] = [];
const launches: ClaudeOptions[] = [];
export async function runClaude(options: ClaudeOptions, run: ClaudeRun) {
  launches.push(options);
  runs.push(run);
  await once(run.signal, 'abort');
  return 'cancelled';
}

async function fixture(t: TestContext, seed?: (store: SessionStore) => void) {
  const serverModule = new URL('../src/server.ts?native-input-test', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './claude.ts' && context.parentURL === serverModule)
        return { shortCircuit: true, url: import.meta.url };
      return next(specifier, context);
    },
  });
  const { createProxyServer }: typeof import('../src/server.ts') = await import(
    serverModule
  ).finally(() => hooks.deregister());
  const dataDir = mkdtempSync(join(tmpdir(), 'ccdt-send-'));
  const token = randomUUID();
  if (seed) {
    const store = new SessionStore(dataDir);
    try {
      seed(store);
    } finally {
      store.close();
    }
  }
  const server = createProxyServer({
    token,
    dataDir,
    claude: { executable: join(dataDir, 'unused') },
    tls: { cert: Buffer.from(defaultCertificate.cert), key: Buffer.from(defaultCertificate.key) },
    tunnel: {},
    files: false,
    maxRuns: 2,
  });
  const sockets: WebSocket[] = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await server.close();
    runs.length = 0;
    launches.length = 0;
    rmSync(dataDir, { recursive: true, force: true });
  });
  const url = await server.listen(0);
  const tls = { ca: defaultCertificate.cert, servername: 'default.example.test' };
  async function connect() {
    const socket = new WebSocket(url.replace('http', 'ws') + '/ws', tls);
    sockets.push(socket);
    const frames = on(socket, 'message', { signal: AbortSignal.timeout(10_000), close: ['close'] });
    const events: SessionEvent[] = [];
    const queues: MessageQueue[] = [];
    const updated: string[] = [];
    async function next() {
      const frame = await frames.next();
      assert.ok(!frame.done);
      const message = serverMessageSchema.parse(JSON.parse(frame.value[0].toString()));
      if (message.type === 'session.event') events.push(message.event);
      if (message.type === 'session.queue') queues.push(message.queue);
      if (message.type === 'session.updated' && message.session.activeRun)
        updated.push(message.session.id);
      return message;
    }
    await once(socket, 'open');
    socket.send(
      JSON.stringify({
        type: 'auth',
        token,
        protocolVersion: PROTOCOL_VERSION,
        deviceName: 'test',
      }),
    );
    socket.send(JSON.stringify({ type: 'device', id: randomUUID() }));
    while ((await next()).type !== 'ready') continue;
    async function request(command: { type: string; requestId?: string; [key: string]: unknown }) {
      const requestId = command.requestId ?? randomUUID();
      socket.send(JSON.stringify({ ...command, requestId }));
      for (;;) {
        const reply = await next();
        if (reply.type === 'response' && reply.requestId === requestId) return reply;
      }
    }
    return { request, events, updated, queues };
  }
  return { connect, store: server.store, serverModule };
}

test('unreadable credentials reject new inputs before commit and preserve a queued draft for retry', async (t) => {
  const { connect, store } = await fixture(t);
  const sender = await connect();
  const created = await sender.request({ type: 'server.session.create', title: 'billing' });
  assert.ok(created.ok && created.sessionId);
  const sessionId = created.sessionId;
  const key = 'sk-ant-api03-' + randomUUID();
  const file = join(store.directory, 'credentials.json');
  writeFileSync(file, JSON.stringify({ apiKey: key, use: 'unknown' }));
  assert.ok((await sender.request({ type: 'quota.watch', active: true })).ok);
  assert.equal(quotas.wanted(), false);
  const itemId = randomUUID();
  const first = await sender.request({
    type: 'message.send',
    sessionId,
    requestId: itemId,
    text: 'draft',
  });
  assert.ok(!first.ok && first.code === 'credential_read_failed');
  assert.equal(JSON.stringify(first).includes(key), false);
  assert.ok((await sender.request({ type: 'queue.add', sessionId, itemId, text: 'draft' })).ok);
  const send = { type: 'queue.send', sessionId, itemId };
  const blocked = await sender.request(send);
  assert.ok(!blocked.ok && blocked.code === 'credential_read_failed');
  assert.equal(launches.length, 0);
  assert.equal(store.userMessage(sessionId, itemId), undefined);
  assert.equal(store.queue(sessionId).paused, true);
  assert.deepEqual(
    store.queue(sessionId).items.map((item) => item.id),
    [itemId],
  );
  writeFileSync(file, JSON.stringify({ apiKey: key, use: 'api-key' }));
  assert.ok((await sender.request(send)).ok);
  assert.equal(store.queue(sessionId).items.length, 0);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].environment?.[API_KEY_VARIABLE], key);
});

test('first and additional native inputs commit before subscribers, plugins and the SDK see them', async (t) => {
  const { connect, store } = await fixture(t);
  const sender = await connect();
  const other = await connect();
  const created = await sender.request({ type: 'server.session.create', title: 'atomic send' });
  assert.ok(created.ok && created.sessionId);
  const sessionId = created.sessionId;
  const first = { type: 'message.send', requestId: randomUUID(), sessionId, text: 'first' };
  const extra = { ...first, requestId: randomUUID(), text: 'extra' };
  const history = () => store.get(sessionId).events.map((e) => e.payload);
  const observed: EventPayload[] = [];
  const atPublication: (EventPayload | undefined)[] = [];
  const transactions: boolean[] = [];
  const observe = ServiceEvents.prototype.observe;
  t.mock.method(
    ServiceEvents.prototype,
    'observe',
    function (this: ServiceEvents, event: SessionEvent) {
      transactions.push(store.database.isTransaction);
      if (event.payload.type === 'message.user') atPublication.push(history().at(-1));
      observed.push(event.payload);
      observe.call(this, event);
    },
  );
  const fail = () =>
    store.database.exec(`
    CREATE TEMP TRIGGER fail_submission BEFORE INSERT ON events
    WHEN json_extract(NEW.data, '$.payload.status') = 'submitted'
    BEGIN SELECT RAISE(ABORT, 'submission failed'); END;
  `);
  const allow = () => store.database.exec('DROP TRIGGER fail_submission');
  assert.ok((await sender.request({ type: 'session.subscribe', sessionId })).ok);
  fail();
  assert.equal((await sender.request(first)).ok, false);
  assert.equal(store.get(sessionId).session.activeRun, null);
  assert.deepEqual(history(), []);
  assert.equal(sender.events.length, 0);
  assert.equal(observed.length, 0);
  assert.equal(runs.length, 0);
  allow();
  assert.ok((await other.request(first)).ok);
  assert.deepEqual(
    other.events.map((e) => e.payload.type),
    ['message.user', 'run.status', 'message.delivery'],
  );
  assert.deepEqual(observed, history());
  assert.equal(runs.length, 1);
  const [run] = runs;
  const input = run.input.stream();
  assert.equal((await input.next()).value?.uuid, first.requestId);
  const open = { type: 'text.delta', messageId: randomUUID(), text: 'pending' } as const;
  run.emit(open);
  const before = history();
  fail();
  assert.equal((await other.request(extra)).ok, false);
  assert.deepEqual(history(), before);
  assert.deepEqual(observed, before);
  assert.deepEqual(
    other.events.map((e) => e.payload),
    before,
  );
  allow();
  assert.ok((await sender.request(extra)).ok);
  assert.deepEqual(history().slice(-3), [
    open,
    { type: 'message.user', messageId: extra.requestId, text: extra.text, scenario: 'chat' },
    { type: 'message.delivery', messageId: extra.requestId, status: 'submitted' },
  ]);
  assert.deepEqual(observed, history());
  assert.deepEqual(
    sender.events.map((e) => e.payload),
    history(),
  );
  const repeat = await connect();
  assert.ok((await repeat.request(first)).ok);
  assert.ok((await repeat.request(extra)).ok);
  assert.equal((await input.next()).value?.uuid, extra.requestId);
  const last = { ...first, requestId: randomUUID(), text: 'last' };
  assert.ok((await repeat.request(last)).ok);
  assert.equal((await input.next()).value?.uuid, last.requestId);
  assert.equal(runs.length, 1);
  run.input.close();
  assert.equal((await input.next()).done, true);
  assert.equal(
    history().filter((e) => e.type === 'message.delivery' && e.status === 'queued').length,
    3,
  );
  assert.ok(!transactions.includes(true));
  assert.deepEqual(
    atPublication,
    [first, extra, last].map(({ requestId }) => ({
      type: 'message.delivery',
      messageId: requestId,
      status: 'submitted',
    })),
  );
});

test('a failed observer after commit cannot strand a run or cause another native handoff', async (t) => {
  const { connect, store } = await fixture(t);
  const sender = await connect();
  const created = await sender.request({ type: 'server.session.create', title: 'observer' });
  assert.ok(created.ok && created.sessionId);
  const sessionId = created.sessionId;
  const first = { type: 'message.send', requestId: randomUUID(), sessionId, text: 'first' };
  const extra = { ...first, requestId: randomUUID(), text: 'extra' };
  const warn = t.mock.method(console, 'warn', () => {});
  const observe = ServiceEvents.prototype.observe;
  t.mock.method(
    ServiceEvents.prototype,
    'observe',
    function (this: ServiceEvents, event: SessionEvent) {
      if (event.payload.type === 'message.user' || event.payload.type === 'run.status')
        throw new Error('observer failed');
      observe.call(this, event);
    },
  );
  const retry = await connect();
  for (const command of [first, extra]) {
    assert.ok((await sender.request(command)).ok);
    assert.ok((await retry.request(command)).ok);
  }
  assert.equal(warn.mock.callCount(), 3);
  assert.ok(sender.updated.includes(sessionId));
  assert.equal(runs.length, 1);
  const input = runs[0].input.stream();
  assert.equal((await input.next()).value?.uuid, first.requestId);
  assert.equal((await input.next()).value?.uuid, extra.requestId);
  assert.deepEqual(
    store
      .get(sessionId)
      .events.flatMap(({ payload }) =>
        payload.type === 'message.delivery' ? [payload.status] : [],
      ),
    ['submitted', 'submitted', 'queued', 'queued'],
  );
  runs[0].input.close();
  assert.equal((await input.next()).done, true);
});

test('retries after a restart expose interrupted legacy sends without replaying or relabelling history', async (t) => {
  const cases = [
    'alone',
    'running',
    'additional',
    'additionalWithTool',
    'submitted',
    'queued',
    'received',
    'completed',
    'terminal',
  ] as const;
  const commands = new Map<
    string,
    { type: string; requestId: string; sessionId: string; text: string }
  >();
  const { connect, store } = await fixture(t, (seed) => {
    const device = { id: randomUUID(), name: 'test' };
    for (const stage of cases) {
      const sessionId = seed.create(randomUUID(), stage, 'D:\\test', device).id;
      const runId = randomUUID();
      const connectionId = randomUUID();
      const messageId = randomUUID();
      commands.set(stage, { type: 'message.send', requestId: messageId, sessionId, text: stage });
      const append = (payload: EventPayload) => seed.append(sessionId, runId, payload);
      const message = { type: 'message.user', messageId, text: stage, scenario: 'chat' } as const;
      const running = { type: 'run.status', status: 'running', connectionId } as const;
      if (stage === 'terminal') {
        append({ ...running, surface: 'terminal' });
        append(message);
        append({ ...running, status: 'completed', surface: 'terminal' });
        continue;
      }
      if (stage === 'additional' || stage === 'additionalWithTool') {
        const previous = randomUUID();
        append({ ...message, messageId: previous });
        append(running);
        append({ type: 'message.delivery', messageId: previous, status: 'submitted' });
        if (stage === 'additionalWithTool') {
          append({ type: 'message.delivery', messageId: previous, status: 'queued' });
          append({
            type: 'tool.requested',
            toolId: randomUUID(),
            name: 'Read',
            input: '',
            target: 'Linux',
          });
          const pending = randomUUID();
          append({ ...message, messageId: pending });
          append({ type: 'message.delivery', messageId: pending, status: 'submitted' });
        }
        append(message);
        continue;
      }
      append(message);
      if (stage === 'alone') continue;
      append(running);
      if (stage === 'running') continue;
      if (stage === 'completed') {
        append({ ...running, status: 'completed' });
        continue;
      }
      for (const status of ['submitted', 'queued', 'received'] as const) {
        append({ type: 'message.delivery', messageId, status });
        if (status === stage) break;
      }
    }
  });
  const retry = await connect();
  const different = await connect();
  for (const stage of cases) {
    const command = commands.get(stage)!;
    const { session, events } = store.get(command.sessionId);
    assert.equal(session.activeRun, null);
    const statuses = events.flatMap(({ payload }) =>
      payload.type === 'message.delivery' && payload.messageId === command.requestId
        ? [payload.status]
        : [],
    );
    const response = await retry.request(command);
    if (['alone', 'running', 'additional', 'additionalWithTool'].includes(stage)) {
      assert.ok(!response.ok && response.code === 'delivery_unconfirmed', stage);
      assert.deepEqual(statuses, []);
    } else {
      assert.ok(response.ok, stage);
      if (stage === 'submitted') assert.deepEqual(statuses, ['submitted', 'not_sent']);
      else if (stage === 'queued')
        assert.deepEqual(statuses, ['submitted', 'queued', 'unconfirmed']);
      else if (stage === 'received')
        assert.deepEqual(statuses, ['submitted', 'queued', 'received']);
      else assert.deepEqual(statuses, []);
    }
    const conflict = await different.request({ ...command, text: 'different' });
    assert.ok(!conflict.ok && conflict.code === 'request_conflict');
    assert.deepEqual(store.get(command.sessionId).events, events);
  }
  assert.equal(runs.length, 0);
});

test('a failed queue.send keeps the draft and the one-time move notice until a committed retry', async (t) => {
  const { connect, store } = await fixture(t);
  const sender = await connect();
  const created = await sender.request({ type: 'server.session.create', title: 'from queue' });
  assert.ok(created.ok && created.sessionId);
  const sessionId = created.sessionId;
  const device = store.get(sessionId).session.device!;
  store.promptValues(sessionId);
  store.move(sessionId, join(store.directory, 'moved'), device);

  // The command must reach the CLI as a command, even with a project change pending.
  const text = '/project:check arguments';
  assert.ok((await sender.request({ type: 'message.send', sessionId, text })).ok);
  const [run] = runs;
  const input = run.input.stream();
  assert.equal((await input.next()).value?.message.content, text);
  assert.equal(store.get(sessionId).session.prompt?.told, undefined);

  const itemId = randomUUID();
  const draft = { type: 'queue.add', sessionId, itemId, text: 'continue here' };
  assert.ok((await sender.request(draft)).ok);
  const queue = store.queue(sessionId);
  assert.deepEqual(
    queue.items.map((item) => item.id),
    [itemId],
  );
  const before = store.get(sessionId).events;
  sender.queues.length = 0;
  store.database.exec(
    'CREATE TEMP TRIGGER fail_queued BEFORE INSERT ON events ' +
      "WHEN json_extract(NEW.data, '$.payload.status') = 'submitted' " +
      "BEGIN SELECT RAISE(ABORT, 'submission failed'); END",
  );
  const send = { type: 'queue.send', sessionId, itemId };
  const failed = await sender.request(send);
  assert.ok(!failed.ok && failed.code === 'internal_error');
  assert.deepEqual(store.get(sessionId).events, before);
  assert.deepEqual(store.queue(sessionId), queue);
  assert.deepEqual(store.get(sessionId).session.queued, { count: 1, paused: false });
  assert.equal(store.get(sessionId).session.prompt?.told, undefined);
  assert.ok(sender.queues.every((snapshot) => snapshot.items[0]?.id === itemId));

  store.database.exec('DROP TRIGGER fail_queued');
  assert.ok((await sender.request(send)).ok);
  assert.deepEqual(sender.queues.at(-1), { items: [], paused: false });
  assert.deepEqual(store.queue(sessionId), { items: [], paused: false });
  assert.equal(store.get(sessionId).session.queued, undefined);
  assert.ok((await sender.request(draft)).ok);
  const next = (await input.next()).value;
  assert.equal(next?.uuid, itemId);
  assert.match(String(next?.message.content), /moved this session.*moved.*\n\ncontinue here$/);
  assert.equal(runs.length, 1);
  assert.deepEqual(
    store
      .get(sessionId)
      .events.flatMap(({ payload }) => (payload.type === 'message.user' ? [payload.text] : [])),
    [text, draft.text],
  );
  run.input.close();
  assert.equal((await input.next()).done, true);
});

// Only the account read is simulated. Saving, switching and selecting a credential use the real service.
export const accountStatus = async () => ({ loggedIn: false });
export const savedTokenMalformed = () => false;

test('credential switches affect the next native run while logout remains blocked by active runs', async (t) => {
  const { connect, serverModule } = await fixture(t);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './native-account.ts' && context.parentURL === serverModule)
        return { shortCircuit: true, url: import.meta.url };
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const sender = await connect();
  const observer = await connect();
  const start = async (title: string) => {
    const created = await sender.request({ type: 'server.session.create', title });
    assert.ok(created.ok && created.sessionId);
    assert.ok(
      (await sender.request({ type: 'message.send', sessionId: created.sessionId, text: title }))
        .ok,
    );
  };
  assert.ok((await observer.request({ type: 'quota.watch', active: true })).ok);
  assert.equal(quotas.wanted(), true);
  await start('subscription');
  const key = 'sk-ant-api03-' + randomUUID();
  assert.ok((await sender.request({ type: 'account.apiKey', key })).ok);
  assert.equal(quotas.wanted(), false);
  assert.equal(launches[0].environment?.[API_KEY_VARIABLE], undefined);
  const blocked = await observer.request({ type: 'account.logout' });
  assert.ok(!blocked.ok && blocked.code === 'native_busy');
  await start('key');
  assert.equal(launches[1].environment?.[API_KEY_VARIABLE], key);
  assert.ok((await observer.request({ type: 'account.use', use: 'subscription' })).ok);
  assert.equal(quotas.wanted(), true);
  assert.equal(launches[1].environment?.[API_KEY_VARIABLE], key);
  assert.ok((await observer.request({ type: 'quota.watch', active: false })).ok);
  assert.equal(quotas.wanted(), false);
});
