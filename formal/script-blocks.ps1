param([Parameter(Mandatory)][string]$Root, [string[]]$Files)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Block($body) {
  if ($null -eq $body) { return }
  foreach ($stmt in $body.Statements) { ConvertStatement $stmt }
}
function ConvertStatement($s) {
  $kind = $s.GetType().Name
  $node = [ordered]@{ line=$s.Extent.StartLineNumber; kind=$kind }
  switch ($kind) {
    'IfStatementAst' {
      $node.kind='choice'
      $arms=[Collections.Generic.List[object]]::new()
      foreach ($clause in $s.Clauses) { $arms.Add(@(Block $clause.Item2)) }
      $arms.Add(@(Block $s.ElseClause))
      $node.arms=$arms
    }
    'SwitchStatementAst' {
      $node.kind='choice'
      $arms=[Collections.Generic.List[object]]::new()
      foreach ($clause in $s.Clauses) { $arms.Add(@(Block $clause.Item2)) }
      $arms.Add(@(Block $s.Default))
      $node.arms=$arms
    }
    {$_ -in 'ForStatementAst','ForEachStatementAst','WhileStatementAst','DoWhileStatementAst','DoUntilStatementAst'} {
      $node.kind='loop'; $node.body=@(Block $s.Body)
    }
    'TryStatementAst' {
      $node.kind='try'; $node.body=@(Block $s.Body); $node.cleanup=@(Block $s.Finally)
      $arms=[Collections.Generic.List[object]]::new()
      foreach ($c in $s.CatchClauses) { $arms.Add(@(Block $c.Body)) }
      $node.arms=$arms
    }
    'FunctionDefinitionAst' { $node.kind='define' }
    'ReturnStatementAst' { $node.kind='return' }
    'ExitStatementAst' { $node.kind='exit' }
    'ThrowStatementAst' { $node.kind='throw' }
    'BreakStatementAst' { $node.kind='break' }
    'ContinueStatementAst' { $node.kind='continue' }
  }
  return $node
}
$output = @{}
foreach ($file in $Files.Split('|')) {
  $tokens=$null; $errors=$null
  $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $Root $file),[ref]$tokens,[ref]$errors)
  if ($errors.Count) { throw $errors[0] }
  $roots=[Collections.Generic.List[object]]::new()
  foreach ($b in $ast.FindAll({param($n) $n -is [Management.Automation.Language.ScriptBlockAst]},$true)) {
    $roots.Add(@((Block $b.BeginBlock);(Block $b.ProcessBlock);(Block $b.EndBlock)))
  }
  $output[$file]=$roots
}
ConvertTo-Json -Compress -Depth 100 -InputObject $output
