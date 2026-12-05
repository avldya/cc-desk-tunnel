------------------------------- MODULE Store -------------------------------
EXTENDS FiniteSets
CONSTANTS Members, Inputs, Nil
VARIABLES folder, view, registry, pending, original, title, created
vars == <<folder,view,registry,pending,original,title,created>>
Init == /\ folder = [s \in Members |-> "A"] /\ view = folder /\ registry = "A"
        /\ pending = {} /\ original = Nil /\ title = Nil /\ created = FALSE
\* Uncommitted SQLite rows are private; progress records which member updates
\* succeeded. Crash or exception discards the transaction and cached metadata.
MoveRow(s) == /\ s \notin pending /\ pending' = pending \cup {s}
              /\ UNCHANGED <<folder,view,registry,original,title,created>>
Commit == /\ pending = Members /\ pending' = {}
          /\ registry' = IF registry = "A" THEN "B" ELSE "A"
          /\ folder' = [s \in Members |-> registry'] /\ view' = folder'
          /\ UNCHANGED <<original,title,created>>
Rollback == /\ pending # {} /\ pending' = {} /\ view' = folder
            /\ UNCHANGED <<folder,registry,original,title,created>>
Create(v) == /\ ~created /\ created' = TRUE /\ original' = v /\ title' = v
             /\ UNCHANGED <<registry,folder,view,pending>>
Rename(v) == /\ created /\ title' = v /\ UNCHANGED <<created,original,registry,folder,view,pending>>
Retry(v) == /\ created /\ v \in Inputs /\ UNCHANGED vars
Next == Commit \/ Rollback \/ (\E s \in Members : MoveRow(s))
        \/ \E v \in Inputs : Create(v) \/ Rename(v) \/ Retry(v)
Spec == Init /\ [][Next]_vars
AtomicMove == view = folder /\ \A s \in Members : folder[s] = registry
ImmutableInput == [][created => original' = original]_vars
=============================================================================
