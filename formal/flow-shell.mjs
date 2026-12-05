import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export function shell(file, source, graph) {
  const ast = JSON.parse(
    execFileSync(process.env.SHFMT || 'shfmt', ['--language-dialect', 'bash', '--to-json'], {
      input: source,
      encoding: 'utf8',
      maxBuffer: 64 << 20,
      windowsHide: true,
    }),
  );
  if (file === 'deploy/manage.sh') {
    const bytes = Buffer.from(source);
    const cases = ast.Stmts.map((s) => s.Cmd).filter(
      (c) =>
        c?.Type === 'CaseClause' &&
        bytes.subarray(c.Word.Pos.Offset, c.Word.End.Offset).toString() === '"$command"',
    );
    const names = new Set(
      cases.flatMap((c) => c.Items.flatMap((i) => i.Patterns.map((w) => w.Parts[0]?.Value))),
    );
    for (const alias of ['*', '--help', '-h']) names.delete(alias);
    const model = readFileSync(new URL('./ManagerCommands.tla', import.meta.url), 'utf8');
    const set = model.match(/Ops\s*==\s*\{([^}]*)\}/)?.[1] ?? '';
    assert.deepEqual(
      [...names].sort(),
      [...set.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort(),
      'manage.sh command drift',
    );
  }
  const add = (n, k, edges) => {
    const id = graph.node(n.Pos?.Line ?? n.Position?.Line ?? 1, k, edges);
    graph.nodes[id].column = n.Pos?.Col ?? 1;
    graph.nodes[id].endLine = n.End?.Line ?? graph.nodes[id].line;
    return id;
  };
  // In a tested function or pipeline the shell may continue after a nonzero
  // status even under errexit. Keep both continuations at intermediate statements.
  const block = (list, ok, bad, ctx) =>
    (list ?? []).reduceRight(
      (next, n, index, all) =>
        stmt(n, next, index === all.length - 1 ? bad : add(n, 'nonzero', [next, bad]), ctx),
      ok,
    );
  // Split status propagation in conditions: only the last command decides a list's status.
  function condition(list, yes, no, ctx) {
    if (!list?.length) return yes;
    return block(list.slice(0, -1), stmt(list.at(-1), yes, no, ctx), ctx.error, ctx);
  }
  const sources = new Set();
  function substitutions(obj, ctx) {
    if (!obj || typeof obj !== 'object') return;
    if ((obj.Type === 'CmdSubst' || obj.Type === 'ProcSubst') && !sources.has(obj)) {
      sources.add(obj);
      graph.entry(add(obj, 'subprocess', [block(obj.Stmts, graph.done, graph.error, ctx)]));
    }
    for (const [key, item] of Object.entries(obj))
      if (!['Stmts', 'Cmd', 'Body', 'Then', 'Else', 'Cond', 'Do', 'X', 'Y', 'Items'].includes(key))
        substitutions(item, ctx);
  }
  function stmt(n, ok, bad, ctx) {
    if (!n) return ok;
    if (n.Negated) return command(n.Cmd, n, bad, ok, ctx);
    return command(n.Cmd, n, ok, bad, ctx);
  }
  function command(c, n, ok, bad, ctx) {
    if (!c) return add(n, 'redirect', [ok, bad]);
    substitutions(c, ctx);
    switch (c.Type) {
      case 'FuncDecl': {
        const body = stmt(c.Body, graph.done, graph.error, { ...ctx, ret: graph.done });
        graph.entry(add(c, 'function', [body]));
        return add(c, 'define', [ok]);
      }
      case 'Block':
      case 'Subshell':
        return block(c.Stmts, ok, bad, ctx);
      case 'IfClause': {
        const clause = (k) => {
          if (!k) return ok;
          const yes = block(k.Then, ok, bad, ctx);
          return k.Cond ? condition(k.Cond, yes, clause(k.Else), ctx) : yes;
        };
        return clause(c);
      }
      case 'ForClause':
      case 'WhileClause': {
        const repeat = add(c, 'loop', []);
        const body = block(c.Do, repeat, bad, { ...ctx, brk: ok, cont: repeat });
        if (c.Cond)
          graph.edges(repeat, [condition(c.Cond, c.Until ? ok : body, c.Until ? body : ok, ctx)]);
        else graph.edges(repeat, [body, ok]);
        return repeat;
      }
      case 'BinaryCmd': {
        const right = stmt(c.Y, ok, bad, ctx);
        if (c.Op === 10) return stmt(c.X, right, bad, ctx);
        if (c.Op === 11) return stmt(c.X, ok, right, ctx);
        return stmt(c.X, right, add(c, 'pipe', [right, bad]), ctx);
      }
      case 'CaseClause':
        return add(c, 'switch', [ok, ...(c.Items ?? []).map((i) => block(i.Stmts, ok, bad, ctx))]);
      case 'CallExpr': {
        const name = c.Args?.[0]?.Parts?.[0]?.Value;
        if (name === 'return' || name === 'exit' || name === 'break' || name === 'continue')
          return add(c, name, [
            name === 'break'
              ? ctx.brk
              : name === 'continue'
                ? ctx.cont
                : name === 'return'
                  ? ctx.ret
                  : graph.done,
            ...(name === 'return' || name === 'exit' ? [bad] : []),
          ]);
        return add(c, name === 'trap' ? 'trap' : name ? 'command' : 'assign', [ok, bad]);
      }
      default:
        return add(c, 'shellOp', [ok, bad]);
    }
  }
  const ctx = { error: graph.error, ret: graph.done, brk: graph.done, cont: graph.done };
  graph.entry(add(ast, 'entry', [block(ast.Stmts, graph.done, graph.error, ctx)]));
}
