----------------------------- MODULE AcpSession -----------------------------
EXTENDS Naturals, Sequences
CONSTANT Fixed
VARIABLES phase,msg,sent,request,decisions,expired,open,queue,active,local,awaiting
D == INSTANCE Delivery WITH Messages <- {"A","B"}, Approvals <- {"q"}, Limit <- 1
wire == <<phase,msg,sent,request,decisions,expired>>
ui == <<open,queue,active,local,awaiting>>
vars == <<wire,ui>>
Init == /\ D!Init /\ open=TRUE /\ queue = <<>> /\ active="none" /\ awaiting=FALSE
        /\ local=[m \in {"A","B"} |-> "new"]
Prompt(m) == /\ open /\ local[m]="new" /\ queue'=Append(queue,m) /\ local'=[local EXCEPT ![m]="queued"]
             /\ UNCHANGED <<wire,active,open,awaiting>>
Send == /\ open /\ queue # <<>> /\ (Fixed => active="none") /\ D!Submit(Head(queue))
        /\ active'=Head(queue) /\ local'=[local EXCEPT ![Head(queue)]="waiting"] /\ queue'=Tail(queue)
        /\ UNCHANGED <<open,awaiting>>
End == /\ active # "none" /\ msg[active] = "received" /\ active'="none"
       /\ local'=[local EXCEPT ![active]="done"] /\ UNCHANGED <<wire,open,queue,awaiting>>
Detach == /\ open /\ open'=FALSE /\ queue' = <<>> /\ active'="none" /\ awaiting'=FALSE
          /\ local'=[m \in {"A","B"} |-> IF Fixed /\ local[m] \in {"queued","waiting"} THEN "cancelled" ELSE local[m]]
          /\ UNCHANGED wire
SDK == /\ (\E m \in {"A","B"} : D!Yield(m) \/ D!Observe(m)) /\ UNCHANGED ui
Ask == /\ open /\ D!Ask("q") /\ awaiting'=TRUE /\ UNCHANGED <<open,queue,active,local>>
Answer == /\ open /\ awaiting /\ (\E r \in {"allowed","denied"} : D!Decide("q",r))
          /\ awaiting'=FALSE /\ UNCHANGED <<open,queue,active,local>>
Next == End \/ Detach \/ SDK \/ Send \/ Ask \/ Answer \/ (\E m \in {"A","B"} : Prompt(m))
        \/ (~open /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
OneWaiter == \A m \in {"A","B"} : local[m] = "waiting" => open /\ active=m
ClosedSettles == ~open => ~awaiting /\ \A m \in {"A","B"} : local[m] \notin {"queued","waiting"}
=============================================================================
