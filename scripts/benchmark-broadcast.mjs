// Time a complete projects broadcast on loopback, through receipt and parsing by every
// window. Run with Node 24 from a checkout with dependencies. No real account is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION } from '@cc-desk-tunnel/protocol';
import { createProxyServer } from '../apps/server/src/server.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'ccdt-broadcast-'));
const token = randomUUID();
const device = { id: randomUUID(), name: 'bench' };
const service = createProxyServer({ dataDir, token, files: false, host: '127.0.0.1' });
const sockets = [];
const count = 100;
const samples = 40;

function received(socket, match) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('Timed out waiting for broadcast')), 10000);
    function message(raw) {
      const frame = JSON.parse(raw.toString());
      if (frame.type === 'connection.error' || (frame.type === 'response' && !frame.ok))
        done(new Error(frame.code));
      else if (match(frame)) done();
    }
    function done(error) {
      clearTimeout(timer);
      socket.off('message', message);
      if (error) reject(error);
      else resolve();
    }
    socket.on('message', message);
  });
}

try {
  for (let i = 0; i < count; i++) service.store.register(device, 'D:\\work\\' + i);
  const url = (await service.listen(0)).replace('http:', 'ws:') + '/ws';
  const result = {
    node: process.version,
    protocol: PROTOCOL_VERSION,
    projects: count,
    samples,
    runs: [],
  };
  for (const windows of [2, 16]) {
    while (sockets.length < windows) {
      const socket = new WebSocket(url);
      sockets.push(socket);
      await once(socket, 'open');
      const auth = received(
        socket,
        (frame) => frame.type === 'ready' && frame.projects.length === count,
      );
      socket.send(
        JSON.stringify({
          type: 'auth',
          protocolVersion: PROTOCOL_VERSION,
          token,
          deviceName: device.name,
        }),
      );
      socket.send(JSON.stringify({ type: 'device', id: device.id }));
      await auth;
    }
    const milliseconds = [];
    for (let i = -5; i < samples; i++) {
      const name = windows + '-' + i;
      const requestId = randomUUID();
      const all = sockets.map((socket) =>
        received(
          socket,
          (frame) =>
            frame.type === 'projects' &&
            frame.projects.length === count &&
            frame.projects[0].name === name,
        ),
      );
      all.push(
        received(sockets[0], (frame) => frame.type === 'response' && frame.requestId === requestId),
      );
      const start = performance.now();
      sockets[0].send(
        JSON.stringify({ type: 'project.rename', requestId, path: 'D:\\work\\0', name }),
      );
      await Promise.all(all);
      if (i >= 0) milliseconds.push(performance.now() - start);
    }
    const sorted = milliseconds.toSorted((a, b) => a - b);
    assert.equal(sorted.length, samples);
    result.runs.push({
      windows,
      p50: sorted[Math.ceil(samples * 0.5) - 1],
      p95: sorted[Math.ceil(samples * 0.95) - 1],
      milliseconds,
    });
  }
  const text = JSON.stringify(result, null, 2);
  const file = process.argv.find((arg) => arg.startsWith('--out='))?.slice(6);
  if (file) writeFileSync(file, text, { flag: 'wx' });
  console.log(text);
} finally {
  for (const socket of sockets) socket.terminate();
  await service.close();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
}
