import ts from 'typescript';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

// Each slice retains the value of one actual useState cell and the identity of
// the writer. Inputs and computed data are abstract; literal protocols and
// boolean toggles remain distinguishable. Callback props can write from the
// parent setter's domain even when invoked outside the declaring component.
export function reactState(root, files, out) {
  const paths = files
    .filter((f) => f.startsWith('apps/desktop/src/') && /\.tsx?$/.test(f))
    .map((f) => join(root, f));
  const program = ts.createProgram(paths, {
    target: ts.ScriptTarget.ESNext,
    jsx: ts.JsxEmit.Preserve,
    strictNullChecks: true,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    noEmit: true,
  });
  const checker = program.getTypeChecker(),
    setters = new Map(),
    fields = [];
  const unwrap = (n) =>
    n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) ? unwrap(n.expression) : n;
  function literal(n) {
    n = unwrap(n);
    if (!n) return '@undefined';
    if (n.kind === ts.SyntaxKind.NullKeyword) return '@null';
    if (n.kind === ts.SyntaxKind.TrueKeyword) return '@true';
    if (n.kind === ts.SyntaxKind.FalseKeyword) return '@false';
    if (ts.isStringLiteralLike(n)) return 'string:' + n.text;
    if (ts.isNumericLiteral(n)) return 'number:' + n.text;
    return null;
  }
  function values(n) {
    n = unwrap(n);
    if (n && ts.isConditionalExpression(n)) return [...values(n.whenTrue), ...values(n.whenFalse)];
    if (n && ts.isArrowFunction(n)) return values(n.body);
    return [literal(n) ?? '@computed'];
  }
  const walk = (n, visitor) => {
    visitor(n);
    ts.forEachChild(n, (c) => walk(c, visitor));
  };
  const sources = paths.map((path) => program.getSourceFile(path));
  for (const src of sources)
    walk(src, (n) => {
      if (
        !ts.isVariableDeclaration(n) ||
        !ts.isArrayBindingPattern(n.name) ||
        !n.initializer ||
        !ts.isCallExpression(n.initializer) ||
        !/(^|\.)useState$/.test(n.initializer.expression.getText(src))
      )
        return;
      const [cell, setter] = n.name.elements;
      if (!setter || !ts.isBindingElement(setter)) return;
      const pos = (node) => src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
      const tuple = checker.getTypeAtLocation(n.initializer);
      const t = checker.getTypeOfPropertyOfType(tuple, '0') ?? checker.getTypeAtLocation(cell);
      const members = t.isUnion() ? t.types : [t];
      const typeValues = members.map((v) =>
        v.flags & ts.TypeFlags.StringLiteral
          ? 'string:' + v.value
          : v.flags & ts.TypeFlags.NumberLiteral
            ? 'number:' + v.value
            : v.flags & ts.TypeFlags.BooleanLiteral
              ? '@' + v.intrinsicName
              : v.flags & ts.TypeFlags.Null
                ? '@null'
                : v.flags & ts.TypeFlags.Undefined
                  ? '@undefined'
                  : null,
      );
      const field = {
        file: src.fileName.replaceAll('\\', '/').split('apps/desktop/src/').at(-1),
        line: pos(n),
        cell: cell.getText(src),
        typeValues: typeValues.every((v) => v !== null) ? typeValues : null,
        initial: values(n.initializer.arguments[0]),
        writers: [],
      };
      fields.push(field);
      setters.set(checker.getSymbolAtLocation(setter.name), { field, decl: setter.name });
    });
  for (const src of sources)
    walk(src, (n) => {
      if (!ts.isIdentifier(n)) return;
      const binding = setters.get(checker.getSymbolAtLocation(n));
      if (!binding || binding.decl === n) return;
      const call = n.parent,
        arg = ts.isCallExpression(call) && call.expression === n ? unwrap(call.arguments[0]) : null;
      const toggle =
        arg &&
        ts.isArrowFunction(arg) &&
        ts.isPrefixUnaryExpression(arg.body) &&
        arg.body.operator === ts.SyntaxKind.ExclamationToken &&
        arg.body.operand.getText(src) === arg.parameters[0]?.name.getText(src);
      binding.field.writers.push({
        line: src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1,
        values: arg ? values(arg) : ['@computed'],
        toggle: !!toggle,
        passed: !arg,
      });
    });
  const symbols = new Map();
  const symbol = (v) => {
    if (!symbols.has(v)) symbols.set(v, symbols.size + 1);
    return symbols.get(v);
  };
  const set = (xs) => '{' + [...new Set(xs)].join(',') + '}';
  const seq = (xs) => '<<' + xs.join(',') + '>>';
  const init = [],
    allowed = [],
    writers = [],
    outputs = [],
    toggles = [];
  const yes = symbol('@true'),
    no = symbol('@false');
  for (const [index, f] of fields.entries()) {
    f.id = index + 1;
    const observed = [...new Set([...f.initial, ...f.writers.flatMap((w) => w.values)])];
    const domain = (f.typeValues ?? observed).map(symbol);
    const resolve = (vs) => vs.flatMap((v) => (v === '@computed' ? domain : [symbol(v)]));
    init.push(set(resolve(f.initial)));
    allowed.push(set(domain));
    const ids = [];
    for (const w of f.writers) {
      w.id = outputs.length + 1;
      ids.push(w.id);
      outputs.push(set(resolve(w.values)));
      if (w.toggle) toggles.push(outputs.length);
    }
    writers.push(set(ids));
  }
  writeFileSync(
    join(out, 'RendererCells.tla'),
    [
      '---------------- MODULE RendererCells ----------------',
      'EXTENDS Naturals, Sequences',
      'VARIABLES field, value, writer',
      'Initial == ' + seq(init),
      'Allowed == ' + seq(allowed),
      'Writers == ' + seq(writers),
      'Outputs == ' + seq(outputs),
      'Toggles == ' + set(toggles),
      'vars == <<field,value,writer>>',
      'Init == /\\ field \\in 1..Len(Initial) /\\ value \\in Initial[field] /\\ writer = 0',
      'Set(w) == /\\ w \\in Writers[field] /\\ writer\\x27 = w /\\ UNCHANGED field',
      '          /\\ IF w \\in Toggles THEN value\\x27 = IF value = ' +
        yes +
        ' THEN ' +
        no +
        ' ELSE ' +
        yes +
        ' ELSE value\\x27 \\in Outputs[w]',
      'Next == (\\E w \\in Writers[field] : Set(w)) \\/ UNCHANGED vars',
      'Spec == Init /\\ [][Next]_vars',
      'Typed == value \\in Allowed[field]',
      'Owned == writer = 0 \\/ writer \\in Writers[field]',
      '====',
      '',
    ]
      .join('\n')
      .replaceAll('\\x27', "'"),
  );
  writeFileSync(join(out, 'RendererCells.cfg'), 'SPECIFICATION Spec\nINVARIANTS Typed Owned\n');
  writeFileSync(join(out, 'RendererCells.json'), JSON.stringify({ symbols: [...symbols], fields }));
  return { fields: fields.length, writers: outputs.length };
}
