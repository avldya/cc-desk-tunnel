import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
assert.deepEqual(policy('BrowserPolicy').sort(), [...browserCommands].sort());
const config = readFileSync(join(directory, 'Protocol.cfg'), 'utf8');
assert.deepEqual(
  [...config.matchAll(/"([^"]+)"/g)].map((match) => match[1]).sort(),
  [...browserCommands].sort(),
);
console.log(`Protocol: ${expected.length} RPCs, ${browserCommands.size} enabled for browsers.`);
