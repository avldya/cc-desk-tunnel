import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yaml from 'js-yaml';
import { javascript } from './flow-js.mjs';
import { shell } from './flow-shell.mjs';
import { reactState } from './react-state.mjs';
import { pipelines } from './pipeline.mjs';
import { ipc } from './ipc-model.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const here = fileURLToPath(new URL('.', import.meta.url));
const run = (exe, args, input) =>
  execFileSync(exe, args, {
    cwd: root,
    input,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 << 20,
  });
function blocks(roots, g) {
  const ctx = { ret: g.done, brk: g.done, cont: g.done, error: g.error };
  const block = (list, next, c) => list.reduceRight((tail, n) => stmt(n, tail, c), next);
  function stmt(n, next, c) {
    const add = (kind, to) => g.node(n.line, kind, to);
    if (n.kind === 'choice')
      return add(
        'branch',
        n.arms.map((arm) => block(arm, next, c)),
      );
    if (n.kind === 'loop') {
      const repeat = add('loop', []);
      g.edges(repeat, [
        block(n.body, repeat, { ...c, brk: next, cont: repeat }),
        block(n.otherwise ?? [], next, c),
      ]);
      return repeat;
    }
    if (n.kind === 'try') {
      const final = (end) => block(n.cleanup ?? [], end, c);
      const guarded = {
        ret: final(c.ret),
        brk: final(c.brk),
        cont: final(c.cont),
        error: final(c.error),
      };
      const tail = final(next);
      const errors = [guarded.error, ...n.arms.map((arm) => block(arm, tail, guarded))];
      return block(n.body, block(n.otherwise ?? [], tail, guarded), {
        ...guarded,
        error: add('catchDispatch', errors),
      });
    }
    if (n.kind === 'with') return block(n.body, next, c);
    const jumps = { return: c.ret, exit: g.done, throw: c.error, break: c.brk, continue: c.cont };
    return add(n.kind, n.kind in jumps ? [jumps[n.kind]] : [next, c.error]);
  }
  for (const list of roots) g.entry(block(list, g.done, ctx));
}

function recipe(file, source, g) {
  if (file.endsWith('.nsh')) {
    // The project's three NSIS macros. Read their actions in order, branching on
    // isUpdated so uninstall during replacement preserves the PATH registration.
    const lines = source.split(/\r?\n/);

    let next = g.done,
      alternate = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const s = lines[i].trim();
      if (!s || s.startsWith(';')) continue;
      if (s === '!macroend') {
        next = g.done;
        alternate = null;
        continue;
      }
      if (s.startsWith('!macro ')) {
        g.entry(next);
        continue;
      }
      if (s.startsWith('$' + '{endIf}')) {
        alternate = next;
        continue;
      }
      if (s.startsWith('$' + '{if')) {
        next = g.node(i + 1, 'ifUpdated', [next, alternate ?? g.done]);
        continue;
      }
      next = g.node(i + 1, s.split(/\s/)[0], [next, g.error]);
    }
    return;
  }
  if (file.endsWith('Dockerfile')) {
    let next = g.done;
    const lines = source.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--)
      if (/^[A-Z]+\s/.test(lines[i])) next = g.node(i + 1, 'buildInstruction', [next, g.error]);
    g.entry(next);
    return;
  }
  const cfg = yaml.load(source);
  if (cfg.jobs) {
    for (const [name, job] of Object.entries(cfg.jobs)) {
      let next = g.done;
      for (const step of [...(job.steps ?? [])].reverse()) {
        const work = g.node(1, name + ':' + (step.name ?? step.uses ?? 'run'), [next, g.error]);
        next = step.if ? g.node(1, 'stepGuard', [work, next]) : work;
      }
      g.entry(g.node(1, name, [next, ...(job.if ? [g.done] : []), g.error]));
    }
  } else
    for (const name of Object.keys(cfg.services ?? {})) {
      const stop = g.node(1, 'stop ' + name, [g.done]);
      const start = g.node(1, 'start ' + name, []);
      g.edges(start, [g.node(1, 'running', [stop, start]), g.error]);
      g.entry(start);
    }
}
function localGraph(file) {
  const nodes = [
      { line: 0, kind: 'return', to: [0] },
      { line: 0, kind: 'uncaught', to: [1] },
    ],
    roots = new Set();
  return {
    file,
    nodes,
    roots,
    done: 0,
    error: 1,
    node(line, kind, edges) {
      nodes.push({ line, kind, to: [...new Set(edges)] });
      return nodes.length - 1;
    },
    edges(id, to) {
      nodes[id].to = [...new Set(to)];
    },
    entry(id) {
      roots.add(id);
    },
  };
}
export function generate(output) {
  mkdirSync(output, { recursive: true });
  const inventory = run(process.execPath, ['formal/inventory.mjs'])
    .trim()
    .split(/\r?\n/)
    .map((row) => row.split('\t')[0]);
  const files = [...new Set([...inventory, 'deploy/docker/Dockerfile'])].sort();
  const psFiles = files.filter((f) => f.endsWith('.ps1'));
  const ps = JSON.parse(
    run(
      process.env.PWSH ?? 'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        join(here, 'script-blocks.ps1'),
        '-Root',
        root,
        '-Files',
        psFiles.join('|'),
      ],
      undefined,
    ),
  );
  const chunks = [];
  let chunk,
    rows = ['file\tmodel\tentries\tsites\tedges'];
  const set = (items) => '{' + items.join(',') + '}';
  for (const file of files) {
    const src = readFileSync(join(root, file), 'utf8');
    const g = localGraph(file);
    if (/\.(tsx?|[cm]?js)$/.test(file)) javascript(file, src, g);
    else if (file.endsWith('.sh')) shell(file, src, g);
    else if (file.endsWith('.ps1')) blocks(ps[file], g);
    else if (file.endsWith('.py'))
      blocks(
        JSON.parse(run(process.env.PYTHON ?? 'python', [join(here, 'script-blocks.py')], src)),
        g,
      );
    else recipe(file, src, g);
    if (!g.roots.size) throw Error('No model entry for ' + file);
    if (!chunk || chunk.nodes.length + g.nodes.length > 1700) {
      chunk = {
        name: 'Source' + String(chunks.length + 1).padStart(3, '0'),
        nodes: [],
        roots: [],
        deferred: [],
        resumes: [],
      };
      chunks.push(chunk);
    }
    const offset = chunk.nodes.length + 1;
    for (const [i, n] of g.nodes.entries()) {
      if (!n.to.length || n.to.some((v) => !Number.isInteger(v) || v < 0 || v >= g.nodes.length))
        throw Error(file + ':' + n.line + ' invalid destination');
      chunk.nodes.push({ ...n, file, to: n.to.map((id) => id + offset) });
      if (n.kind === 'suspend') chunk.deferred.push(offset + i);
      if (n.kind === 'resume') chunk.resumes.push(offset + i);
    }
    chunk.roots.push(...[...g.roots].map((id) => id + offset));
    rows.push(
      [
        file,
        chunk.name,
        g.roots.size,
        g.nodes.length,
        g.nodes.reduce((a, n) => a + n.to.length, 0),
      ].join('\t'),
    );
  }
  writeFileSync(join(output, 'SourceFlow.tla'), readFileSync(join(here, 'SourceFlow.tla')));
  for (const c of chunks) {
    writeFileSync(
      join(output, c.name + '.tla'),
      [
        '---------------- MODULE ' + c.name + ' ----------------',
        'EXTENDS SourceFlow',
        'StartNodes == ' + set(c.roots),
        'SuspendNodes == ' + set(c.deferred),
        'ResumeNodes == ' + set(c.resumes),
        'Successors == <<',
        c.nodes.map((n) => set(n.to)).join(',\n'),
        '>>',
        '====',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(output, c.name + '.cfg'),
      [
        'CONSTANTS',
        ' Roots <- StartNodes',
        ' Edges <- Successors',
        ' Deferred <- SuspendNodes',
        ' Resumes <- ResumeNodes',
        'SPECIFICATION Spec',
        'INVARIANT Defined',
        'PROPERTY Suspension',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(output, c.name + '.json'),
      JSON.stringify(c.nodes.map((n, i) => ({ pc: i + 1, ...n }))),
    );
  }
  writeFileSync(join(output, 'coverage.tsv'), rows.join('\n') + '\n');
  const cells = reactState(root, files, output);
  return {
    files: files.length,
    ...cells,
    chunks: [
      ...chunks.map((c) => c.name),
      'RendererCells',
      ipc(root, output),
      ...pipelines(root, files, output),
    ],
    sites: chunks.reduce((n, c) => n + c.nodes.length, 0),
  };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (!process.argv[2])
    throw Error('Pass an output directory for generated TLC modules and source maps.');
  console.log(generate(resolve(process.argv[2])));
}
