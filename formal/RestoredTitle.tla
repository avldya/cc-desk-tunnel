---------------------------- MODULE RestoredTitle ----------------------------
EXTENDS Naturals
VARIABLES current,outstanding,attached,last,title,shown
H == INSTANCE TerminalHandoff WITH Tickets <- {1,2}, Nil <- 0
snapshot == <<current,outstanding,attached,last>>
vars == <<snapshot,title,shown>>
Init == /\ H!Init /\ title="unset" /\ shown="other"
Rename == /\ title' \in {"first","next"} /\ shown'=IF attached THEN title' ELSE shown
          /\ UNCHANGED snapshot
Attach(t) == /\ H!Attach(t) /\ shown'="reconnecting" /\ UNCHANGED title
Paint(t) == /\ H!Paint(t)
            /\ shown'=(IF current=t /\ title#"unset" THEN title ELSE shown) /\ UNCHANGED title
Detach == /\ H!Detach /\ UNCHANGED <<shown,title>>
Next == Rename \/ Detach \/ \E t \in {1,2} : Attach(t) \/ Paint(t)
Spec == Init /\ [][Next]_vars
Restored == attached /\ title#"unset" => shown=title
Owned == H!CurrentSnapshot
=============================================================================
