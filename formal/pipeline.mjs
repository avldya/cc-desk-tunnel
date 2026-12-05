import { readFileSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import yaml from 'js-yaml';

// A selected matrix job represents its aggregate GitHub result. A failed matrix
// member leaves that result failed. Retrying that job can change it to success.
export function pipelines(root, files, out) {
  const names = [];
  for (const file of files.filter((f) => f.startsWith('.github/workflows/'))) {
    const jobs = yaml.load(readFileSync(join(root, file), 'utf8')).jobs;
    const ids = Object.keys(jobs);
    const name =
      'Workflow' +
      basename(file, '.yml')
        .split('-')
        .map((w) => w[0].toUpperCase() + w.slice(1))
        .join('');
    const listed = (xs) => '{' + xs.map(JSON.stringify).join(',') + '}';
    for (const j of Object.values(jobs))
      for (const key of [j.needs ?? []].flat())
        if (!ids.includes(key)) throw Error(file + ' missing dependency ' + key);
    const needs = ids.map(
      (k) => 'j = ' + JSON.stringify(k) + ' -> ' + listed([jobs[k].needs ?? []].flat()),
    );
    const guarded = ids.filter((k) => jobs[k].if);
    const lines = [
      '---------------- MODULE ' + name + ' ----------------',
      'EXTENDS FiniteSets',
      'Jobs == ' + listed(ids),
      'Needs(j) == CASE ' + needs.join('\n  [] '),
      'Restricted == ' + listed(guarded),
      'VARIABLES job, release, published',
      'vars == <<job,release,published>>',
      'Init == /\\ job = [j \\in Jobs |-> "waiting"] /\\ release \\in BOOLEAN /\\ published = FALSE',
      'Start(j) == /\\ job[j] \\in {"waiting","failed"} /\\ (j \\notin Restricted \\/ release)',
      '            /\\ (\\A p \\in Needs(j) : job[p] = "passed") /\\ job\\x27 = [job EXCEPT ![j] = "running"]',
      '            /\\ UNCHANGED <<release,published>>',
      'End(j) == /\\ job[j] = "running" /\\ (\\E v \\in {"passed","failed"} : job\\x27 = [job EXCEPT ![j] = v])',
      '          /\\ UNCHANGED <<release,published>>',
      'Ordered == \\A j \\in Jobs : job[j] \\in {"running","passed"} => \\A p \\in Needs(j) : job[p] = "passed"',
    ];
    if (ids.includes('attach')) {
      // This independent release condition is documented in scripts/release.mjs and the manifest.
      lines.push(
        'Publish == /\\ release /\\ job["attach"] = "passed" /\\ published\\x27 = TRUE /\\ UNCHANGED <<job,release>>',
        'Complete == published => release /\\ (\\A j \\in {"windows","macos","linux","cli-linux-arm64","server","images","attach"} : job[j]="passed")',
      );
    } else {
      lines.push('Publish == FALSE /\\ UNCHANGED vars', 'Complete == ~published');
    }
    lines.push(
      'Next == Publish \\/ (\\E j \\in Jobs : Start(j) \\/ End(j)) \\/ UNCHANGED vars',
      'Spec == Init /\\ [][Next]_vars',
      '====',
      '',
    );
    writeFileSync(join(out, name + '.tla'), lines.join('\n').replaceAll('\\x27', "'"));
    writeFileSync(join(out, name + '.cfg'), 'SPECIFICATION Spec\nINVARIANTS Ordered Complete\n');
    names.push(name);
  }
  return names;
}
