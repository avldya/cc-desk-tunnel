----------------------------- MODULE FileCopy -----------------------------
EXTENDS Integers
VARIABLES size, dest, policy, phase, stop, staged
vars == <<size,dest,policy,phase,stop,staged>>
Init == /\ size \in 0..2 /\ dest \in -1..2 /\ policy \in {"skip","replace","resume"}
        /\ phase = "inspect" /\ stop = FALSE /\ staged = FALSE
Skip == dest >= 0 /\ policy = "skip"
Same == dest = size /\ policy = "resume"
Inspect == /\ phase = "inspect" /\ ~stop
           /\ phase' = IF Skip THEN "skipped" ELSE IF Same THEN "done" ELSE "copy"
           /\ UNCHANGED <<size,dest,policy,stop,staged>>
Stage == /\ phase = "copy" /\ ~stop /\ staged' = TRUE /\ UNCHANGED <<size,dest,policy,phase,stop>>
Complete == /\ phase = "copy" /\ ~stop /\ dest' = size /\ staged' = FALSE /\ phase' = "done"
            /\ UNCHANGED <<size,policy,stop>>
Abort == /\ phase \in {"inspect","copy"} /\ stop' = TRUE /\ UNCHANGED <<size,dest,policy,phase,staged>>
Fail == /\ phase \in {"copy","inspect"} /\ phase' = "failed" /\ staged' = FALSE
        /\ UNCHANGED <<size,dest,policy,stop>>
Done == phase \in {"skipped","done","failed"}
Next == Inspect \/ Stage \/ Complete \/ Abort \/ Fail \/ (Done /\ UNCHANGED vars)
AbortCleanup == stop /\ Fail
Spec == Init /\ [][Next]_vars /\ WF_vars(AbortCleanup)
HonestCopy == phase = "done" => dest = size
NoStageAfterClose == Done => ~staged
CancelSettles == stop ~> Done
=============================================================================
