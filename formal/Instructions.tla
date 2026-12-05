----------------------------- MODULE Instructions -----------------------------
CONSTANTS Editors, Contents, Empty
VARIABLES saved, seen, pending, result
vars == <<saved,seen,pending,result>>
Init == /\ saved = Empty /\ seen = [e \in Editors |-> Empty] /\ pending = {} /\ result = "none"
Read(e) == /\ seen' = [seen EXCEPT ![e] = saved] /\ pending' = pending \cup {e}
           /\ result' = "read" /\ UNCHANGED saved
Save(e,new) ==
  /\ e \in pending /\ pending' = pending \ {e} /\ UNCHANGED seen
  /\ IF saved = seen[e] THEN /\ saved' = new /\ result' = "written"
                        ELSE /\ UNCHANGED saved /\ result' = "conflict"
Next == \E e \in Editors : Read(e) \/ \E v \in Contents \cup {Empty} : Save(e,v)
Spec == Init /\ [][Next]_vars
NoLostUpdate == [][\A e \in pending \ pending' :
                   saved # seen[e] => result' = "conflict" /\ saved' = saved]_vars
=============================================================================
