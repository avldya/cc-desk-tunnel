import ts from 'typescript';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function channels(root, file, methods) {
  const ast = ts.createSourceFile(
    file,
    readFileSync(join(root, 'apps/desktop/electron', file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const entries = [];
  function walk(n) {
    if (ts.isCallExpression(n)) {
      const kind = methods[n.expression.getText(ast)],
        key = n.arguments[0];
      if (kind && key && ts.isStringLiteralLike(key))
        entries.push({
          name: key.text,
          kind,
          line: ast.getLineAndCharacterOfPosition(n.getStart(ast)).line + 1,
        });
    }
    ts.forEachChild(n, walk);
  }
  walk(ast);
  return entries;
}
export function ipc(root, out) {
  const main = channels(root, 'main.cjs', {
    handle: 'invoke',
    'ipcMain.handle': 'invoke',
    'ipcMain.on': 'send',
  });
  const preload = channels(root, 'preload.cjs', {
    invoke: 'invoke',
    'ipcRenderer.send': 'send',
    'ipcRenderer.sendSync': 'sync',
  });
  const registry = new Map(main.map((m) => [m.name, m.kind]));
  assert.equal(registry.size, main.length, 'duplicate main process handler');
  for (const e of preload)
    assert.equal(registry.get(e.name), e.kind === 'sync' ? 'send' : e.kind, e.name);
  assert.deepEqual(
    [...new Set(preload.map((e) => e.name))].sort(),
    [...registry.keys()].sort(),
    'IPC registration drift',
  );
  const set = (entries) => '{' + entries.map((e) => JSON.stringify(e.name)).join(',') + '}';
  const parts = [
    '--------------- MODULE ElectronDispatch ---------------',
    'Calls == ' + set(preload),
    'Invoke == ' + set(preload.filter((e) => e.kind === 'invoke')),
    'Sync == ' + set(preload.filter((e) => e.kind === 'sync')),
    'MainInvoke == ' + set(main.filter((e) => e.kind === 'invoke')),
    'MainSend == ' + set(main.filter((e) => e.kind === 'send')),
    'VARIABLES op,stage,live,delivered',
    'vars == <<op,stage,live,delivered>>',
    'Init == /\\ op \\in Calls /\\ stage="submitted" /\\ live=TRUE /\\ delivered=FALSE',
    'Receive == /\\ stage="submitted" /\\ stage\\x27 = IF op \\in Invoke THEN "await" ELSE IF op \\in Sync THEN "sync" ELSE "event"',
    '           /\\ UNCHANGED <<op,live,delivered>>',
    'Settle == /\\ stage \\in {"sync","await"} /\\ stage\\x27 \\in {"result","error"} /\\ UNCHANGED <<op,live,delivered>>',
    'Finish == /\\ stage \\in {"result","error","event"} /\\ delivered\\x27 = (live /\\ stage # "event") /\\ stage\\x27="finished" /\\ UNCHANGED <<op,live>>',
    'Destroy == /\\ live /\\ live\\x27=FALSE /\\ UNCHANGED <<op,stage,delivered>>',
    'Next == Receive \\/ Settle \\/ Finish \\/ Destroy \\/ (stage="finished" /\\ UNCHANGED vars)',
    'Spec == Init /\\ [][Next]_vars',
    'HandlerExists == (stage = "await" => op \\in MainInvoke) /\\ (stage \\in {"sync","event"} => op \\in MainSend)',
    'NoReplyOnSend == delivered => op \\in Invoke \\cup Sync',
    '====',
    '',
  ];
  writeFileSync(join(out, 'ElectronDispatch.tla'), parts.join('\n').replaceAll('\\x27', "'"));
  writeFileSync(
    join(out, 'ElectronDispatch.cfg'),
    'SPECIFICATION Spec\nINVARIANTS HandlerExists NoReplyOnSend\n',
  );
  writeFileSync(join(out, 'ElectronDispatch.json'), JSON.stringify({ main, preload }));
  return 'ElectronDispatch';
}
