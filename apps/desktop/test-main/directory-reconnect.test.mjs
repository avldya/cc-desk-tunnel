import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PROTOCOL_VERSION } from '@cc-desk-tunnel/protocol';
import { ProxyClient } from '../src/client.ts';

function fixture(t) {
  const saved = globalThis.WebSocket;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor(_url, protocol) {
      this.protocol = protocol;
    }
    send(raw) {
      this.sent.push(JSON.parse(raw));
    }
    message(value) {
      this.onmessage({ data: JSON.stringify(value) });
    }
    close() {
      this.readyState = 3;
      this.onclose({ code: 1006 });
    }
  }
  globalThis.WebSocket = Socket;
  const client = new ProxyClient();
  t.after(() => {
    client.disconnect();
    globalThis.WebSocket = saved;
  });
  const device = { id: randomUUID(), name: 'device' };
  const now = new Date().toISOString();
  const session = {
    id: randomUUID(),
    title: 'held',
    projectPath: 'D:\\work',
    device,
    permissionMode: 'auto',
    createdAt: now,
    updatedAt: now,
    activeRun: null,
  };
  const full = {
    type: 'ready',
    protocolVersion: PROTOCOL_VERSION,
    serverDeviceId: randomUUID(),
    historyId: randomUUID(),
    directoryId: randomUUID(),
    version: '0.3.25',
    connectionId: randomUUID(),
    adapter: 'simulation',
    sessions: [session],
    projects: [{ device, path: session.projectPath, root: randomUUID(), createdAt: now }],
  };
  const again = {
    ...full,
    directoryUnchanged: true,
    sessions: [],
    projects: [],
    connectionId: randomUUID(),
  };
  const connect = () => client.connect('ws://127.0.0.1:1/ws', randomUUID(), device);
  connect();
  client.socket.onopen();
  client.socket.message(full);
  function reconnect() {
    const previous = client.socket;
    previous.close();
    client.retryNow();
    const socket = client.socket;
    socket.onopen();
    return socket;
  }
  return { client, full, again, connect, reconnect };
}

test('an unchanged directory survives reconnect without changing the auth frame or starting a new cache', (t) => {
  const { client, full, again, connect, reconnect } = fixture(t);
  const { sessions, projects } = client.state;
  const firstAuth = client.socket.sent;
  const socket = reconnect();
  assert.equal(socket.protocol, 'ccdt-directory.' + full.directoryId);
  assert.deepEqual(socket.sent, firstAuth);
  socket.message(again);
  assert.equal(client.state.status, 'connected');
  assert.equal(client.state.connectionId, again.connectionId);
  assert.equal(client.state.sessions, sessions);
  assert.equal(client.state.projects, projects);
  connect();
  assert.equal(client.socket.protocol, undefined);
  assert.deepEqual(client.state.sessions, []);
  assert.deepEqual(client.state.projects, []);
});

test('old services can supply a full directory without a revision', (t) => {
  const { client, full, reconnect } = fixture(t);
  const socket = reconnect();
  socket.message({ ...full, directoryId: undefined, sessions: [], projects: [] });
  assert.equal(client.state.status, 'connected');
  assert.deepEqual(client.state.sessions, []);
  assert.equal(reconnect().protocol, undefined);
});

test('identical session snapshots leave the directory alone and changed sessions retain update order', (t) => {
  const { client, full } = fixture(t);
  const { sessions } = client.state;
  const update = (session) => client.socket.message({ type: 'session.updated', session });
  const session = full.sessions[0];
  update(session);
  assert.equal(client.state.sessions, sessions);
  const earlier = { ...session, id: randomUUID(), updatedAt: '2020-01-01T00:00:00.000Z' };
  const later = { ...session, id: randomUUID(), updatedAt: '2090-01-01T00:00:00.000Z' };
  const tied = { ...session, id: randomUUID() };
  update(earlier);
  update(later);
  update(tied);
  update({ ...session, title: 'moved' });
  assert.deepEqual(
    client.state.sessions.map((s) => s.id),
    [later.id, tied.id, session.id, earlier.id],
  );
});

test('terminal close accommodates a final 30-second output window', async (t) => {
  const { client, full } = fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = client.request({
    type: 'terminal.close',
    sessionId: full.sessions[0].id,
    terminalId: randomUUID(),
  });
  const { requestId } = client.socket.sent.at(-1);
  t.mock.timers.tick(30_001);
  client.socket.message({ type: 'response', requestId, ok: true });
  assert.ok((await request).ok);
});

test('a mismatched reuse reply is discarded and the next attempt asks for a full directory', (t) => {
  const { client, again, reconnect } = fixture(t);
  const socket = reconnect();
  socket.message({ ...again, directoryId: randomUUID() });
  assert.equal(client.state.status, 'reconnecting');
  client.retryNow();
  assert.equal(client.socket.protocol, undefined);
  client.socket.message({ ...again, directoryId: undefined, directoryUnchanged: undefined });
  assert.equal(client.state.status, 'connected');
  assert.deepEqual(client.state.sessions, []);
});
