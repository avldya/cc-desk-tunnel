"""Export Python statement blocks for the source control-flow model."""
import ast
import json
import sys

tree = ast.parse(sys.stdin.buffer.read().decode("utf-8-sig"))
functions = (ast.FunctionDef, ast.AsyncFunctionDef)
def block(stmts):
    result = []
    for stmt in stmts:
        node = {"line": stmt.lineno, "kind": type(stmt).__name__}
        if isinstance(stmt, ast.If):
            node.update(kind="choice", arms=[block(stmt.body), block(stmt.orelse)])
        elif isinstance(stmt, (ast.For, ast.While, ast.AsyncFor)):
            node.update(kind="loop", body=block(stmt.body), otherwise=block(stmt.orelse))
        elif isinstance(stmt, ast.Try):
            node.update(kind="try", body=block(stmt.body), cleanup=block(stmt.finalbody),
                        arms=[block(h.body) for h in stmt.handlers], otherwise=block(stmt.orelse))
        elif isinstance(stmt, (ast.With, ast.AsyncWith)):
            node.update(kind="with", body=block(stmt.body))
        elif isinstance(stmt, (ast.Return, ast.Break, ast.Continue, ast.Raise)):
            node["kind"] = "throw" if isinstance(stmt, ast.Raise) else node["kind"].lower()
        result.append(node)
    return result
print(json.dumps([block(tree.body)] + [block(n.body) for n in ast.walk(tree) if isinstance(n, functions)]))
