-------------------------- MODULE TerminalHandoff --------------------------
CONSTANTS Tickets, Nil
VARIABLES current, outstanding, attached, last
vars == <<current,outstanding,attached,last>>
Init == /\ current = Nil /\ outstanding = {} /\ attached = FALSE /\ last = Nil
Attach(t) == /\ t \notin outstanding /\ current' = t /\ last' = Nil
             /\ outstanding' = outstanding \cup {t} /\ attached' = FALSE
Detach == /\ current' = Nil /\ last' = Nil /\ attached' = FALSE /\ UNCHANGED outstanding
Paint(t) == /\ t \in outstanding /\ outstanding' = outstanding \ {t}
            /\ IF current = t THEN /\ attached' = TRUE /\ last' = t
                              ELSE UNCHANGED <<attached,last>>
            /\ UNCHANGED current
Next == Detach \/ \E t \in Tickets : Attach(t) \/ Paint(t)
Spec == Init /\ [][Next]_vars
CurrentSnapshot == attached => current # Nil /\ last = current
=============================================================================
