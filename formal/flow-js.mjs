import ts from 'typescript';

// Each function (including JSX callbacks) has its own entry and return. Calls
// outside that activation may return or throw; the domain models compose the
// asynchronous operations for which the caller and callee share state.
export function javascript(file, source, graph) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (ast.parseDiagnostics.length)
    throw new Error(file + ': ' + ast.parseDiagnostics[0].messageText);
  const line = (n) => ast.getLineAndCharacterOfPosition(n.getStart(ast)).line + 1;
  const add = (n, kind, exits) => {
    const id = graph.node(line(n), kind, exits);
    const pos = ast.getLineAndCharacterOfPosition(n.getStart(ast));
    graph.nodes[id].column = pos.character + 1;
    graph.nodes[id].endLine = ast.getLineAndCharacterOfPosition(n.end).line + 1;
    if (kind === 'branch' || kind === 'shortCircuit')
      graph.nodes[id].guard = (n.condition ?? n.expression ?? n.left).getText(ast);
    if (kind === 'write' || kind === 'writeCall')
      graph.nodes[id].target = (n.left ?? n.expression ?? n.operand)?.getText(ast);
    return id;
  };
  const children = (n) =>
    n
      .getChildren(ast)
      .filter((c) => c.kind === ts.SyntaxKind.SyntaxList || c.kind > ts.SyntaxKind.LastToken);
  const sequence = (nodes, next, ctx) => nodes.reduceRight((tail, n) => flow(n, tail, ctx), next);
  const functionBodies = new Set();
  function flow(n, next, ctx) {
    if (!n || ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n))
      return next;
    if (ts.isFunctionLike(n)) {
      if (n.body && !functionBodies.has(n)) {
        functionBodies.add(n);
        entry(n.body, n);
      }
      return next;
    }
    if (ts.isSourceFile(n) || ts.isBlock(n)) return sequence([...n.statements], next, ctx);
    if (ts.isIfStatement(n) || ts.isConditionalExpression(n)) {
      const stmt = ts.isIfStatement(n);
      const yes = flow(stmt ? n.thenStatement : n.whenTrue, next, ctx);
      const no = flow(stmt ? n.elseStatement : n.whenFalse, next, ctx);
      return flow(stmt ? n.expression : n.condition, add(n, 'branch', [yes, no]), ctx);
    }
    if (ts.isSwitchStatement(n)) {
      const cases = [];
      let fall = next,
        fallback = next;
      for (const c of [...n.caseBlock.clauses].reverse()) {
        fall = sequence([...c.statements], fall, { ...ctx, brk: next });
        if (ts.isDefaultClause(c)) fallback = fall;
        else cases.push([c, fall]);
      }
      for (const [c, body] of cases)
        fallback = flow(c.expression, add(c, 'case', [body, fallback]), ctx);
      return flow(n.expression, add(n, 'switch', [fallback]), ctx);
    }
    if (ts.isIterationStatement(n, false)) {
      const gate = add(n, 'loop', []);
      const condition =
        n.condition ?? (ts.isWhileStatement(n) || ts.isDoStatement(n) ? n.expression : null);
      const test = flow(condition, gate, ctx);
      const repeat = flow(n.incrementor, test, ctx);
      const labels = new Map(ctx.labels);
      for (let parent = n.parent; ts.isLabeledStatement(parent); parent = parent.parent)
        labels.set(parent.label.text, { brk: next, cont: repeat });
      const body = flow(n.statement, repeat, { ...ctx, labels, brk: next, cont: repeat });
      graph.edges(gate, [body, next]);
      if (ts.isDoStatement(n)) return body;
      const begin =
        ts.isForOfStatement(n) || ts.isForInStatement(n) ? flow(n.expression, test, ctx) : test;
      return flow(n.initializer, begin, ctx);
    }
    if (ts.isTryStatement(n)) {
      const cleanup = (end) => flow(n.finallyBlock, end, ctx);
      const normal = cleanup(next),
        error = cleanup(ctx.error);
      const guarded = {
        ...ctx,
        error,
        ret: cleanup(ctx.ret),
        brk: cleanup(ctx.brk),
        cont: cleanup(ctx.cont),
      };
      const caught = n.catchClause ? flow(n.catchClause.block, normal, guarded) : error;
      return flow(n.tryBlock, normal, { ...guarded, error: caught });
    }
    if (ts.isReturnStatement(n) || ts.isThrowStatement(n)) {
      const throwing = ts.isThrowStatement(n);
      return flow(
        n.expression,
        add(n, throwing ? 'throw' : 'return', [throwing ? ctx.error : ctx.ret]),
        ctx,
      );
    }
    if (ts.isBreakStatement(n) || ts.isContinueStatement(n)) {
      const jump = ts.isBreakStatement(n) ? ctx.brk : ctx.cont;
      return add(n, 'jump', [
        n.label
          ? (ctx.labels.get(n.label.text)?.[ts.isBreakStatement(n) ? 'brk' : 'cont'] ?? jump)
          : jump,
      ]);
    }
    if (ts.isLabeledStatement(n)) {
      const labels = new Map(ctx.labels);
      labels.set(n.label.text, { brk: next, cont: ctx.cont });
      return flow(n.statement, next, { ...ctx, labels });
    }
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(op)
      )
        return flow(n.left, add(n, 'shortCircuit', [flow(n.right, next, ctx), next]), ctx);
      if (
        [
          ts.SyntaxKind.AmpersandAmpersandEqualsToken,
          ts.SyntaxKind.BarBarEqualsToken,
          ts.SyntaxKind.QuestionQuestionEqualsToken,
        ].includes(op)
      )
        return flow(
          n.left,
          add(n, 'shortCircuit', [flow(n.right, add(n, 'write', [next]), ctx), next]),
          ctx,
        );
      if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment)
        return flow(n.left, flow(n.right, add(n, 'write', [next]), ctx), ctx);
    }
    if (ts.isAwaitExpression(n) || ts.isYieldExpression(n)) {
      const resume = add(n, 'resume', [next, ctx.error]);
      return flow(n.expression, add(n, 'suspend', [resume]), ctx);
    }
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const kind = /^set[A-Z]|\.(?:set|delete|add|clear|push|splice)$/.test(
        n.expression.getText(ast),
      )
        ? 'writeCall'
        : 'call';
      return flow(
        n.expression,
        sequence([...(n.arguments ?? [])], add(n, kind, [next, ctx.error]), ctx),
        ctx,
      );
    }
    if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) {
      if ([ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(n.operator))
        return flow(n.operand, add(n, 'write', [next]), ctx);
    }
    if (ts.isVariableDeclaration(n) && n.initializer)
      return flow(n.initializer, add(n, 'initialize', [next]), ctx);
    return sequence(children(n), next, ctx);
  }
  function entry(body, owner) {
    const ctx = {
      error: graph.error,
      ret: graph.done,
      brk: graph.done,
      cont: graph.done,
      labels: new Map(),
    };
    graph.entry(add(owner, 'entry', [flow(body, graph.done, ctx)]));
  }
  entry(ast, ast);
}
