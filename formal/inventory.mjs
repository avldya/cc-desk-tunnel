import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as protocol from '@cc-desk-tunnel/protocol';

const root = fileURLToPath(new URL('../', import.meta.url));
const requested = process.argv[2]?.replaceAll('\\', '/');
if (requested === '--protocol') {
  for (const [group, schemas] of Object.entries({
    RPC: protocol.commandSchema.options,
    frame: [
      protocol.authSchema,
      protocol.webAuthSchema,
      protocol.deviceIdentitySchema,
      protocol.leaveSchema,
      protocol.webActivitySchema,
      protocol.filesAttachSchema,
      protocol.tunnelCarrierSchema,
      protocol.tunnelCredentialsSchema,
      protocol.forwardOfferSchema,
      protocol.forwardAnswerSchema,
      protocol.mcpOfferSchema,
      protocol.projectRemotesSchema,
      protocol.bgOfferSchema,
      protocol.bgAnswerSchema,
      protocol.historyControlSchema,
      ...protocol.terminalControlSchema.options,
    ],
    message: protocol.serverMessageSchema.options,
    event: protocol.eventPayloadSchema.options,
  })) {
    for (const schema of schemas) {
      const discriminator = schema.shape.type;
      for (const type of discriminator.options ?? [discriminator.value])
        console.log(group + '\t' + type);
    }
  }
  process.exit(0);
}
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter(
    (file) =>
      /^(apps|packages|deploy|scripts|\.github\/workflows)\//.test(file) &&
      !/(^|\/)(test(?:-main)?|fixtures)(\/|$)|\/test[^/]*\.sh$|\.d\.ts$/.test(file) &&
      /\.(?:[cm]?js|tsx?|sh|ps1|py|nsh|ya?ml)$/.test(file),
  );
if (requested && requested !== '--all' && !files.includes(requested))
  throw new Error('Pass a tracked product source path from the summary, or --all.');
const compact = (text) => text.replace(/\s+/g, ' ').trim();
for (const file of files) {
  if (requested && requested !== '--all' && file !== requested) continue;
  const source = readFileSync(resolve(root, file), 'utf8');
  const sites = [];
  if (/\.(?:tsx?|[cm]?js)$/.test(file)) {
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const line = (offset) => ast.getLineAndCharacterOfPosition(offset).line + 1;
    const loc = (node) => line(node.getStart(ast)) + '-' + line(node.getEnd());
    const name = (node) =>
      node.name?.getText(ast) ??
      (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent)
        ? node.parent.name.getText(ast)
        : undefined);
    function visit(node, scope) {
      if (ts.isClassDeclaration(node) || ts.isFunctionLike(node)) {
        const label = name(node);
        if (label) scope = scope ? scope + '.' + label : label;
      }
      const emit = (kind, value) =>
        sites.push({ line: line(node.getStart(ast)), scope, kind, value: compact(value) });
      if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
        const yes = ts.isIfStatement(node) ? node.thenStatement : node.whenTrue;
        const no = ts.isIfStatement(node) ? node.elseStatement : node.whenFalse;
        const condition = ts.isIfStatement(node) ? node.expression : node.condition;
        emit(
          'branch',
          condition.getText(ast) + ' -> ' + loc(yes) + ' / ' + (no ? loc(no) : 'fallthrough'),
        );
      } else if (ts.isCaseClause(node))
        emit('case', node.expression.getText(ast) + ' -> ' + loc(node));
      else if (ts.isDefaultClause(node)) emit('default', loc(node));
      else if (ts.isBinaryExpression(node)) {
        const op = node.operatorToken.kind;
        if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment)
          emit('write', node.getText(ast));
        else if (
          [
            ts.SyntaxKind.AmpersandAmpersandToken,
            ts.SyntaxKind.BarBarToken,
            ts.SyntaxKind.QuestionQuestionToken,
          ].includes(op)
        )
          emit(
            'short-circuit',
            node.left.getText(ast) + ' ' + node.operatorToken.getText(ast) + ' ' + loc(node.right),
          );
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(ast);
        if (
          /^(handle|ipcMain\.(handle|on))$/.test(callee) &&
          ts.isStringLiteralLike(node.arguments[0] ?? node)
        )
          emit('ipc', node.arguments[0].text);
        else if (
          /(?:^|\.)(on|once|addEventListener|useEffect|setTimeout|setInterval|then|catch|finally)$/.test(
            callee,
          )
        )
          emit(
            'event',
            callee +
              ' ' +
              (node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])
                ? node.arguments[0].text
                : '') +
              ' -> ' +
              loc(node),
          );
        else if (
          /(?:^set[A-Z]\w*|\.(add|set|delete|clear|push|shift|splice|dispatch|emit|abort|close|send|run|exec))$/.test(
            callee,
          )
        )
          emit('effect', callee + ' -> ' + loc(node));
      } else if (ts.isAwaitExpression(node)) emit('await', loc(node.expression));
      else if (ts.isIterationStatement(node, false)) emit('loop', loc(node));
      else if (ts.isThrowStatement(node) || ts.isCatchClause(node)) emit('exception', loc(node));
      ts.forEachChild(node, (child) => visit(child, scope));
    }
    visit(ast, '');
  } else {
    source.split(/\r?\n/).forEach((s, i) => {
      if (
        /^\s*(if\b|elif\b|else\b|case\b|while\b|for(?:each)?\b|switch\b|try\b|catch\b|trap\b|on:|needs:|restart:|healthcheck:|depends_on:|\$\{If|[a-z][-a-z|]*\))/i.test(
          s,
        )
      )
        sites.push({ line: i + 1, scope: '', kind: 'script', value: s.trim() });
    });
  }
  if (requested)
    for (const site of sites)
      console.log([file + ':' + site.line, site.scope, site.kind, site.value].join('\t'));
  else console.log([file, sites.length, sites.filter((s) => s.kind === 'ipc').length].join('\t'));
}
