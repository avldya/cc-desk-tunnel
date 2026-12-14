// Run in a checkout with its dependencies installed. The service and client share
// a process on loopback. All data and credentials belong to this run alone.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, serverMessageSchema } from '@cc-desk-tunnel/protocol';
import { createProxyServer } from '../apps/server/src/server.ts';
import { defaultCertificate } from '../apps/server/test/fixtures/web-certificates.ts';

const quick = process.argv.includes('--quick');
const sessions = quick ? 100 : 10_000;
const events = quick ? 2_000 : 100_000;
const samples = quick ? 5 : 20;
const token = randomUUID();
const device = { id: randomUUID(), name: 'bench' };
const dataDir = mkdtempSync(join(tmpdir(), 'ccdt-perf-'));
const service = createProxyServer({
  dataDir,
  token,
  host: '127.0.0.1',
  files: false,
  tls: { cert: Buffer.from(defaultCertificate.cert), key: Buffer.from(defaultCertificate.key) },
});
const store = service.store;
const results = { node: process.version, platform: process.platform, sessions, events, samples };

async function measure(test) {
  const values = [];
  for (let i = -3; i < samples; i++) {
    const start = performance.now();
    const elapsed = await test(start);
    if (i >= 0) values.push(elapsed ?? performance.now() - start);
  }
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    p50: sorted[Math.ceil(samples * 0.5) - 1],
    p95: sorted[Math.ceil(samples * 0.95) - 1],
    milliseconds: values,
  };
}

async function login(url, allowReuse) {
  let revision, readyBytes, reused;
  const timing = await measure(async (start) => {
    const protocol = allowReuse && revision ? ['ccdt-directory.' + revision] : [];
    const socket = new WebSocket(url, protocol, {
      ca: defaultCertificate.cert,
      servername: 'default.example.test',
      agent: false,
    });
    const signal = AbortSignal.timeout(10000);
    const frames = on(socket, 'message', { signal, close: ['close'] });
    try {
      await once(socket, 'open', { signal });
      socket.send(
        JSON.stringify({
          type: 'auth',
          token,
          deviceName: device.name,
          protocolVersion: PROTOCOL_VERSION,
          tunnel: false,
        }),
      );
      socket.send(JSON.stringify({ type: 'device', id: device.id }));
      let ready = false;
      for await (const [raw] of frames) {
        const message = serverMessageSchema.parse(JSON.parse(raw.toString()));
        if (message.type === 'ready') {
          ready = true;
          reused = !!message.directoryUnchanged;
          if (reused) {
            assert.ok(protocol.length);
            assert.equal(message.directoryId, revision);
            assert.equal(message.sessions.length, 0);
          } else assert.equal(message.sessions.length, sessions);
          revision = message.directoryId;
          readyBytes = raw.length;
        }
        if (message.type === 'devices' && message.devices.some((item) => item.id === device.id)) {
          assert.ok(ready);
          return performance.now() - start;
        }
      }
      throw new Error('Connection closed before the device appeared');
    } finally {
      if (socket.readyState !== WebSocket.CLOSED) {
        const closed = once(socket, 'close');
        socket.close();
        await closed;
      }
    }
  });
  return { ...timing, readyBytes, reused };
}

try {
  const url = (await service.listen(0)).replace('https:', 'wss:') + '/ws';
  const db = store.database;
  db.exec('BEGIN');
  const session = store.create(randomUUID(), 'test', 'D:\\work', device);
  for (let i = 1; i < sessions; i++) store.create(randomUUID(), 'test ' + i, 'D:\\work', device);
  const insert = db.prepare(
    'INSERT INTO events (session_id, sequence, run_id, data) VALUES (?, ?, ?, ?)',
  );
  for (let i = 0; i < events;) {
    const runId = randomUUID();
    for (let j = 0; j < 20; j++) {
      const event = {
        sessionId: session.id,
        runId,
        sequence: ++i,
        createdAt: new Date().toISOString(),
        payload: { type: 'text.delta', messageId: randomUUID(), text: 'a'.repeat(128) },
      };
      insert.run(session.id, i, runId, JSON.stringify(event));
    }
  }
  db.exec('COMMIT');
  results.full = await login(url, false);
  results.reconnect = await login(url, true);
  for (const [name, after] of [
    ['firstPage', 0],
    ['largeGap', 1],
    ['shortGap', events - 10],
  ]) {
    results[name] = await measure(() => {
      const page = store.history(session.id, randomUUID(), after);
      assert.equal(page.lastSequence, events);
      assert.equal(page.events.length, after === events - 10 ? 10 : 1000);
    });
  }
  results.metricsMiss = await measure(() => {
    assert.equal(store.lastMetrics(session.id), null);
  });
  const output = JSON.stringify(results, null, 2);
  const file = process.argv.find((arg) => arg.startsWith('--out='))?.slice(6);
  if (file) writeFileSync(file, output, { flag: 'wx' });
  console.log(output);
} finally {
  if (store.database.isTransaction) store.database.exec('ROLLBACK');
  await service.close();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
}
