------------------------------ MODULE PluginQueue ------------------------------
EXTENDS Naturals, FiniteSets, Sequences
CONSTANTS Jobs, Capacity, QueueLimit, SettleOnClose
VARIABLES closed, jobs, queue
vars == <<closed,jobs,queue>>
Init == /\ closed = FALSE /\ jobs = [i \in Jobs |-> "new"] /\ queue = <<>>
Running == {i \in Jobs : jobs[i] = "running"}
Offer(i) ==
  /\ jobs[i] = "new"
  /\ IF closed \/ (Cardinality(Running) = Capacity /\ Len(queue) = QueueLimit)
        THEN /\ jobs' = [jobs EXCEPT ![i] = "dropped"] /\ UNCHANGED queue
        ELSE IF Cardinality(Running) < Capacity
             THEN /\ jobs' = [jobs EXCEPT ![i] = "running"] /\ UNCHANGED queue
             ELSE /\ jobs' = [jobs EXCEPT ![i] = "waiting"] /\ queue' = Append(queue,i)
  /\ UNCHANGED closed
Complete ==
  \E i \in Running :
    /\ IF queue # <<>> /\ ~closed
       THEN /\ jobs' = [jobs EXCEPT ![i] = "done", ![Head(queue)] = "running"] /\ queue' = Tail(queue)
       ELSE /\ jobs' = [jobs EXCEPT ![i] = "done"] /\ UNCHANGED queue
    /\ UNCHANGED closed
Shutdown == /\ ~closed /\ closed' = TRUE /\ queue' = <<>>
            /\ jobs' = [i \in Jobs |-> IF SettleOnClose /\ jobs[i] = "waiting" THEN "dropped" ELSE jobs[i]]
Next == Complete \/ Shutdown \/ (\E i \in Jobs : Offer(i)) \/ (closed /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Complete)
Limits == Cardinality(Running) <= Capacity /\ Len(queue) <= QueueLimit
WaitersReachable == {i \in Jobs : jobs[i] = "waiting"} = {queue[k] : k \in 1..Len(queue)}
Drains == closed ~> (Running = {} /\ \A i \in Jobs : jobs[i] # "waiting")
=============================================================================
