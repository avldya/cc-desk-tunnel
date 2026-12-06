----------------------------- MODULE AcpTerminal -----------------------------
\* The ACP prompt queue is shared by normal SDK runs and terminal turns.
EXTENDS Naturals, Sequences
VARIABLES phase,msg,sent,request,decisions,expired,open,queue,active,local,awaiting,
          surface,selected,waiting
A == INSTANCE AcpSession WITH Fixed <- TRUE
wire == <<phase,msg,sent,request,decisions,expired>>
ui == <<open,queue,active,local,awaiting>>
vars == <<wire,ui,surface,selected,waiting>>
Init == /\ A!Init /\ surface="chat" /\ selected="none" /\ waiting="none"
Move == /\ surface' \in {"chat","pty1","pty2"} /\ UNCHANGED <<wire,ui,selected,waiting>>
Prompt(m) == /\ A!Prompt(m) /\ UNCHANGED <<surface,selected,waiting>>
Chat == /\ surface="chat" /\ A!Send /\ selected'="chat" /\ UNCHANGED <<surface,waiting>>
Terminal == /\ open /\ surface#"chat" /\ active="none" /\ queue # <<>>
            /\ active'=Head(queue) /\ queue'=Tail(queue) /\ selected'=surface
            /\ local'=[local EXCEPT ![active']="waiting"] /\ waiting'="reply"
            /\ UNCHANGED <<open,awaiting,wire,surface>>
Reply == /\ open /\ waiting="reply" /\ surface=selected /\ waiting'="working"
         /\ UNCHANGED <<wire,ui,surface,selected>>
Release(result) == /\ open /\ active#"none" /\ selected \in {"pty1","pty2"}
                   /\ (waiting="working" \/ selected#surface)
                   /\ waiting'="none" /\ active'="none" /\ selected'="none"
                   /\ local'=[local EXCEPT ![active]=result]
                   /\ UNCHANGED <<wire,open,queue,awaiting,surface>>
EndChat == /\ selected="chat" /\ A!End /\ selected'="none" /\ UNCHANGED <<surface,waiting>>
SDK == /\ A!SDK /\ UNCHANGED <<surface,selected,waiting>>
Detach == /\ A!Detach /\ selected'="none" /\ waiting'="none" /\ UNCHANGED surface
Next == Move \/ Chat \/ Terminal \/ Reply \/ EndChat \/ SDK \/ Detach
        \/ (\E m \in {"A","B"} : Prompt(m))
        \/ \E result \in {"done","awaiting_terminal","cancelled"} : Release(result)
Spec == Init /\ [][Next]_vars
Single == A!OneWaiter
Closed == A!ClosedSettles /\ (~open => waiting="none")
BoundReply == [][(waiting="reply" /\ waiting'="working") => surface=selected]_vars
=============================================================================
