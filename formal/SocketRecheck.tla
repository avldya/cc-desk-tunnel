--------------------------- MODULE SocketRecheck ---------------------------
\* Two inode identities, a refusing/booting listener, a borrower and cancellation.
VARIABLES path, socket, before, probe, stopped, removed, wrong
vars == <<path,socket,before,probe,stopped,removed,wrong>>
Init == /\ path=1 /\ socket \in {"refusing","listening"} /\ before=0 /\ probe="bind"
        /\ stopped=FALSE /\ removed=0 /\ wrong=FALSE
First == /\ probe="bind" /\ stopped=FALSE /\ before'=path
         /\ probe'=IF socket="listening" THEN "borrower" ELSE "delay"
         /\ UNCHANGED <<path,socket,stopped,removed,wrong>>
Listen == /\ path#0 /\ socket'="listening" /\ UNCHANGED <<path,before,probe,stopped,removed,wrong>>
Replace == /\ path=1 /\ path'=2 /\ socket' \in {"refusing","listening"}
           /\ UNCHANGED <<before,probe,stopped,removed,wrong>>
Stop == /\ stopped'=TRUE /\ UNCHANGED <<path,socket,before,probe,removed,wrong>>
Second == /\ probe="delay" /\ stopped=FALSE
          /\ IF socket="refusing" /\ path=before
             THEN /\ removed'=path /\ path'=0 /\ probe'="retry"
                  /\ wrong'=(removed'#before \/ socket="listening")
             ELSE /\ probe'=IF socket="listening" THEN "borrower" ELSE "retry"
                  /\ UNCHANGED <<removed,path,wrong>>
          /\ UNCHANGED <<socket,before,stopped>>
Next == First \/ Listen \/ Replace \/ Stop \/ Second
Spec == Init /\ [][Next]_vars
SameRefusingSocket == ~wrong
StoppedQuiet == [][stopped => removed'=removed]_vars
=============================================================================
