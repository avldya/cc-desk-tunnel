------------------------------- MODULE Release -------------------------------
EXTENDS Naturals
VARIABLES phase, pointed, verified, attempts, boot, healthy
vars == <<phase,pointed,verified,attempts,boot,healthy>>
Init == /\ phase = "idle" /\ pointed = FALSE /\ verified = FALSE /\ attempts = 0
        /\ boot = "image" /\ healthy = TRUE
Check == /\ phase \in {"idle","available","manual","failed"} /\ phase' = "checking"
         /\ UNCHANGED <<pointed,verified,attempts,boot,healthy>>
Found == /\ phase = "checking" /\ phase' \in {"available","idle","manual","failed"}
         /\ UNCHANGED <<pointed,verified,attempts,boot,healthy>>
Install == /\ phase = "available" /\ ~pointed /\ phase' = "downloading"
           /\ UNCHANGED <<pointed,verified,attempts,boot,healthy>>
Downloaded == /\ phase = "downloading" /\ phase' = "preparing" /\ verified' = TRUE
              /\ UNCHANGED <<pointed,attempts,boot,healthy>>
Failure == /\ phase \in {"downloading","preparing"} /\ phase' = "failed" /\ verified' = FALSE
           /\ UNCHANGED <<pointed,attempts,boot,healthy>>
Publish == /\ phase = "preparing" /\ verified /\ phase' = "restarting"
           /\ pointed' = TRUE /\ attempts' = 0 /\ UNCHANGED <<verified,boot,healthy>>
Boot == /\ boot' = IF pointed /\ attempts < 3 THEN "candidate" ELSE "image"
        /\ attempts' = IF boot' = "candidate" THEN attempts+1 ELSE attempts
        /\ healthy' = FALSE /\ phase' = "idle" /\ UNCHANGED <<pointed,verified>>
Listen == /\ ~healthy /\ healthy' = TRUE
          /\ attempts' = IF boot = "candidate" THEN 0 ELSE attempts
          /\ UNCHANGED <<phase,pointed,verified,boot>>
Next == Check \/ Found \/ Install \/ Downloaded \/ Failure \/ Publish \/ Boot \/ Listen
Spec == Init /\ [][Next]_vars
OnlyVerified == pointed => verified
RetryLimit == attempts \in 0..3
FallbackSticky == [][(attempts = 3 /\ boot = "image" /\ pointed) => attempts' = 3]_vars
=============================================================================
