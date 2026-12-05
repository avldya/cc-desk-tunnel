import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandSchema } from '@cc-desk-tunnel/protocol';
import { browserCommands } from '../apps/server/src/web-commands.ts';

const directory = fileURLToPath(new URL('.', import.meta.url));
const source = readFileSync(join(directory, 'Protocol.tla'), 'utf8');
const policy = (name) => {
  const body = new RegExp(name + '\\s*==\\s*\\{([^}]*)\\}').exec(source);
  assert.ok(body, name);
  return [...body[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
};
const expected = [...policy('DesktopOnly'), ...policy('BrowserPolicy')].sort();
assert.deepEqual(expected, commandSchema.options.map((entry) => entry.shape.type.value).sort());
const config = readFileSync(join(directory, 'Protocol.cfg'), 'utf8');
assert.deepEqual(
  [...config.matchAll(/"([^"]+)"/g)].map((match) => match[1]).sort(),
  [...browserCommands].sort(),
);
console.log(`Protocol: ${expected.length} RPCs, ${browserCommands.size} enabled for browsers.`);
const jar = process.argv[2] ?? process.env.TLA2TOOLS_JAR;
if (!jar) throw new Error('Pass the path of tla2tools.jar or set TLA2TOOLS_JAR.');
const scratch = mkdtempSync(join(tmpdir(), 'ccdt-tlc-'));
function check(name, config, work) {
  return spawnSync(
    'java',
    [
      '-XX:+UseParallelGC',
      '-Xmx512m',
      '-Djava.io.tmpdir=' + scratch,
      '-cp',
      resolve(jar),
      'tlc2.TLC',
      '-workers',
      '1',
      '-metadir',
      join(scratch, work),
      '-config',
      config,
      name,
    ],
    { cwd: directory, encoding: 'utf8', windowsHide: true },
  );
}
try {
  const baseline = check('PluginQueue', 'baseline/PluginQueue.cfg', 'baseline');
  if (baseline.error) throw baseline.error;
  assert.ok(
    baseline.status !== 0 && baseline.stdout.includes('Invariant WaitersReachable is violated'),
    baseline.stdout + baseline.stderr,
  );
  console.log('PluginQueue baseline: confirmed WaitersReachable counterexample.');
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith('.cfg'))
    .sort()) {
    const name = file.slice(0, -4);
    const result = check(name, file, name);
    if (result.error) throw result.error;
    if (result.status !== 0 || !result.stdout.includes('No error has been found.')) {
      process.stderr.write(result.stdout + result.stderr);
      throw new Error(`${name} failed (exit ${result.status}).`);
    }
    console.log(
      name + ': ' + result.stdout.split(/\r?\n/).find((line) => /^\d+ states generated/.test(line)),
    );
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
