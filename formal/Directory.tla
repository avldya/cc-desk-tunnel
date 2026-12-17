----------------------------- MODULE Directory -----------------------------
\* One ready snapshot and the first device identity that follows it. named()
\* has checked this device. A new SSH host alone is not in sessions/projects.
\* SQLite total_changes counts trigger writes too. data_version counts commits
\* on another handle. Either kind of edit may precede or follow registration.
EXTENDS Naturals
CONSTANT CheckStamp
VARIABLES stamp, cached, registered, edits
vars == <<stamp, cached, registered, edits>>
Init == /\ stamp = [local |-> 0, external |-> 0] /\ cached = stamp
        /\ registered = FALSE /\ edits = {}
Edit(kind) ==
  /\ kind \notin edits /\ edits' = edits \cup {kind}
  /\ stamp' = [stamp EXCEPT ![kind] = @ + 1]
  /\ UNCHANGED <<cached, registered>>
Register(trigger) ==
  /\ ~registered /\ registered' = TRUE
  /\ stamp' = [stamp EXCEPT !.local = @ + (IF trigger THEN 2 ELSE 1)]
  /\ edits' = IF trigger THEN edits \cup {"trigger"} ELSE edits
  \* seeDevice can carry the revision forward only for its single insert.
  /\ cached' = IF ~CheckStamp \/ (stamp'.external = cached.external /\
                                  stamp'.local = cached.local + 1)
               THEN stamp' ELSE cached
Reconnect == registered /\ UNCHANGED vars
Next == Reconnect \/ Register(TRUE) \/ Register(FALSE)
        \/ \E kind \in {"local","external"} : Edit(kind)
Spec == Init /\ [][Next]_vars
\* A client presenting the original revision may reconnect after any step.
CurrentSnapshot == stamp = cached => edits = {}
ReuseUnchanged == edits = {} => stamp = cached
=============================================================================
