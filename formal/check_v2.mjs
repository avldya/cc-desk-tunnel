import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readdirSync,
  copyFileSync,
  readFileSync,
} from 'node:fs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from './source-model.mjs';
const dir = fileURLToPath(new URL('.', import.meta.url));
const supplied = process.argv[2] ?? process.env.TLA2TOOLS_JAR;
if (!supplied) throw Error('Pass the path to tla2tools.jar.');
const jar = resolve(supplied);
const scratch = mkdtempSync(join(tmpdir(), 'ccdt-extended-'));
const out = process.argv[3]
  ? mkdtempSync(join(resolve(process.argv[3]), 'ccdt-models-'))
  : join(scratch, 'graphs');
const evidence = { domain: [], generated: [], counterexamples: [] };
// Bind the model parameter to the actual FROM chain (COPY --from contributes
// artifacts, not the source stage's installed node_modules).
const dockerfile = readFileSync(join(dir, '../deploy/docker/Dockerfile'), 'utf8');
const parents = new Map(
  [...dockerfile.matchAll(/^FROM\s+(\S+)\s+AS\s+(\S+)\s*$/gim)].map((m) => [m[2], m[1]]),
);
assert.ok(parents.has('web-build') && parents.has('build'));
const ancestry = new Set();
for (let stage = 'web-build'; parents.has(stage); stage = parents.get(stage)) {
  assert.ok(!ancestry.has(stage), 'Docker stage cycle');
  ancestry.add(stage);
}
assert.equal(
  readFileSync(join(dir, 'ImageBuild.cfg'), 'utf8').match(
    /WebInheritsServerModules\s*=\s*(TRUE|FALSE)/,
  )?.[1],
  ancestry.has('build') ? 'TRUE' : 'FALSE',
  'ImageBuild model differs from the Dockerfile',
);
const baseline = {
  Directory: 'Invariant CurrentSnapshot is violated',
  QueueDelivery: 'Invariant DraftPreserved is violated',
  TerminalDispatch: 'Invariant LiveScreenAtWrite is violated',
  TerminalCommands: 'Invariant EnterAtPromptOnly is violated',
  ImageBuild: 'Invariant NoCrossStageCleanupFailure is violated',
  AcpSession: 'Invariant ClosedSettles is violated',
  ViewRequests: 'Invariant BusyUntilAnswered is violated',
  ManagerCommands: 'Invariant Rollback is violated',
  ComposerDelivery: 'Invariant DraftPreserved is violated',
  EditorConflict: 'Invariant Preserved is violated',
  PickerHistory: 'Invariant Owned is violated',
  PanelTransfer: 'Invariant ViewOwned is violated',
  RestoreTransaction: 'Temporal properties were violated',
  RestoreBoot: 'Invariant Consistent is violated',
  LauncherProbe: 'Invariant CurrentService is violated',
};
function check(name, cwd, negative) {
  const work = join(scratch, 'work-' + name);
  mkdirSync(work);
  const result = spawnSync(
    'java',
    [
      '-XX:+UseParallelGC',
      '-Xmx512m',
      '-Djava.io.tmpdir=' + work,
      '-cp',
      jar,
      'tlc2.TLC',
      '-workers',
      '1',
      '-metadir',
      join(work, 'states'),
      '-config',
      (negative ? 'baseline/' : '') + name + '.cfg',
      name,
    ],
    { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 16 << 20 },
  );
  if (result.error) throw result.error;
  const matched = negative
    ? result.status !== 0 && result.stdout.includes(negative)
    : result.status === 0 && result.stdout.includes('No error has been found.');
  if (!matched) throw Error(name + '\n' + result.stdout + '\n' + result.stderr);
  const stats = result.stdout.match(
    /^(\d+) states generated, (\d+) distinct states found, 0 states left on queue/m,
  );
  console.log(name + ' ' + (negative ? 'baseline: ' + negative : stats?.[0]));
  if (!negative && !stats) throw Error('Missing completed search statistics for ' + name);
  if (negative) {
    evidence.counterexamples.push({ name, expected: negative });
    if (process.argv[3]) {
      const start = result.stdout.indexOf('Error: ');
      writeFileSync(
        join(out, 'counterexamples', name + '.txt'),
        result.stdout.slice(start).replaceAll(scratch, '<work>'),
      );
    }
  } else
    evidence.generated.push({ name, states: Number(stats[2]), generatedStates: Number(stats[1]) });
  return Number(stats?.[2] ?? 0);
}
try {
  const args = [join(dir, 'check.mjs'), jar];
  if (process.argv[3]) {
    const traces = join(out, 'counterexamples');
    mkdirSync(traces);
    args.push(traces);
  }
  const existing = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    windowsHide: true,
  });
  process.stdout.write(existing.stdout ?? '');
  process.stderr.write(existing.stderr ?? '');
  for (const m of (existing.stdout ?? '').matchAll(
    /^(\w+): (\d+) states generated, (\d+) distinct states found, 0 states left on queue/gm,
  ))
    evidence.domain.push({ name: m[1], states: Number(m[3]), generatedStates: Number(m[2]) });
  if (existing.status !== 0) throw existing.error ?? Error('Domain model check failed');
  assert.deepEqual(
    evidence.domain.map(({ name }) => name + '.cfg'),
    readdirSync(dir)
      .filter((file) => file.endsWith('.cfg'))
      .sort(),
    'Missing completed domain model statistics',
  );
  assert.match(
    existing.stdout,
    /^PluginQueue baseline: confirmed WaitersReachable counterexample\./m,
  );
  evidence.counterexamples.push({
    name: 'PluginQueue',
    expected: 'Invariant WaitersReachable is violated',
  });
  for (const [name, negative] of Object.entries(baseline)) check(name, dir, negative);
  assert.deepEqual(
    evidence.counterexamples.map(({ name }) => name + '.cfg').sort(),
    readdirSync(join(dir, 'baseline'))
      .filter((file) => file.endsWith('.cfg'))
      .sort(),
    'Missing counterexample for a baseline configuration',
  );
  const graph = generate(out);
  let states = 0;
  for (const name of graph.chunks) states += check(name, out);
  console.log(
    JSON.stringify({
      ...graph,
      chunks: graph.chunks.length,
      distinctAcrossGeneratedModels: states,
    }),
  );
  if (process.argv[3]) {
    const domain = join(out, 'domain');
    mkdirSync(join(domain, 'baseline'), { recursive: true });
    for (const f of readdirSync(dir).filter((f) => /\.(tla|cfg)$/.test(f)))
      copyFileSync(join(dir, f), join(domain, f));
    for (const f of readdirSync(join(dir, 'baseline')))
      copyFileSync(join(dir, 'baseline', f), join(domain, 'baseline', f));
    writeFileSync(
      join(out, 'verification.json'),
      JSON.stringify({ ...evidence, source: graph }, null, 2) + '\n',
    );
    console.log('Generated modules and source maps: ' + out);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
