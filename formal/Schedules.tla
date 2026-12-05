------------------------------- MODULE Schedules -------------------------------
EXTENDS Naturals
VARIABLES rule, pending, progress, live
vars == <<rule,pending,progress,live>>
Init == /\ rule = "A" /\ pending = "none" /\ progress = "due" /\ live = TRUE
Start == /\ live /\ rule # "absent" /\ progress = "due" /\ pending = "none"
         /\ pending' = "current" /\ UNCHANGED <<rule,progress,live>>
Replace(new) ==
  /\ new \in {"A","B","absent"} /\ new # rule
  /\ rule' = new /\ pending' = IF pending = "none" THEN "none" ELSE "obsolete"
  /\ progress' = IF new = "absent" THEN "absent" ELSE "due"
  /\ UNCHANGED live
Finish(result) ==
  /\ pending # "none" /\ pending' = "none"
  /\ progress' = IF pending = "current" THEN result ELSE progress
  /\ UNCHANGED <<rule,live>>
Toggle == /\ live' = ~live /\ UNCHANGED <<rule,pending,progress>>
Next == Start \/ Toggle \/ (\E r \in {"A","B","absent"} : Replace(r))
        \/ \E r \in {"sent","failed","missed","due","blocked"} : Finish(r)
Spec == Init /\ [][Next]_vars
NoPhantom == (rule = "absent") <=> (progress = "absent")
OldResultIgnored == [][(pending = "obsolete" /\ pending' = "none") => progress' = progress]_vars
=============================================================================
