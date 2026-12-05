----------------------------- MODULE WebWindow -----------------------------
EXTENDS Naturals, FiniteSets
VARIABLES enabled,pending,sessions,sockets,totp,used,peer,command,dispatched,view
W == INSTANCE WebAccess WITH Browsers <- {"b","other"}
P == INSTANCE Protocol WITH ActualBrowser <- {"session.subscribe","message.send"}
access == <<enabled,pending,sessions,sockets,totp,used>>
wire == <<peer,command,dispatched>>
vars == <<access,wire,view>>
Init == W!Init /\ P!Init /\ view="gate"
Greet == /\ W!Attach("b") /\ P!SignIn("browser") /\ view'="workbench"
Access == /\ W!Next
          /\ IF "b" \notin sockets' THEN /\ P!Close /\ view'="gate"
             ELSE UNCHANGED <<wire,view>>
Receive == /\ peer="browser" /\ "b" \in sockets /\ (\E c \in {"session.subscribe","message.send","settings.update"}: P!Receive(c))
           /\ UNCHANGED <<access,view>>
Next == Greet \/ Access \/ Receive
Spec == Init /\ [][Next]_vars
AuthorizedView == (view="workbench" => enabled /\ "b" \in sessions /\ "b" \in sockets) /\ W!Authorized
OnlyAllowed == dispatched => command \in {"session.subscribe","message.send"} /\ view="workbench"
=============================================================================
