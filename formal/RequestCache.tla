--------------------------- MODULE RequestCache ---------------------------
EXTENDS Naturals, Sequences, FiniteSets
CONSTANTS Ids, Inputs, Limit, Nil
VARIABLES running, cache, order
vars == <<running, cache, order>>
Init == /\ running = [i \in Ids |-> Nil] /\ cache = running /\ order = <<>>
Pending == {i \in Ids : running[i] # Nil}
Start(i,input) ==
  /\ cache[i] = Nil /\ Cardinality(Pending) < Limit
  /\ cache' = [cache EXCEPT ![i] = input] /\ running' = [running EXCEPT ![i] = input]
  /\ UNCHANGED order
Finish(i) ==
  /\ i \in Pending /\ running' = [running EXCEPT ![i] = Nil]
  /\ IF Len(order) = Limit
        THEN /\ cache' = [cache EXCEPT ![Head(order)] = Nil] /\ order' = Append(Tail(order),i)
        ELSE /\ UNCHANGED cache /\ order' = Append(order,i)
Retry(i) == /\ cache[i] # Nil /\ UNCHANGED vars
Next == \E i \in Ids : Finish(i) \/ Retry(i) \/ \E v \in Inputs : Start(i,v)
Spec == Init /\ [][Next]_vars
PendingRetained == \A i \in Pending : cache[i] = running[i]
CachePartition == {i \in Ids : cache[i] # Nil} = Pending \cup {order[k] : k \in 1..Len(order)}
Bounded == Len(order) <= Limit /\ Cardinality(Pending) <= Limit
=============================================================================
