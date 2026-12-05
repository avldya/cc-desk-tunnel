------------------------------ MODULE Forward ------------------------------
CONSTANTS Clients, Nil
VARIABLES clients, request, asked, accepted, bound
vars == <<clients,request,asked,accepted,bound>>
Init == /\ clients = {} /\ request = "idle" /\ asked = Nil /\ accepted = FALSE /\ bound = FALSE
Connect(p) == /\ clients' = clients \cup {p} /\ UNCHANGED <<request,asked,accepted,bound>>
Ask(p) == /\ p \in clients /\ request = "idle" /\ request' = "ask" /\ asked' = p
          /\ accepted' = FALSE /\ bound' = FALSE /\ UNCHANGED clients
Answer(p,yes) == /\ p = asked /\ p \in clients /\ request = "ask" /\ accepted' = yes
                 /\ request' = IF yes THEN "awaitOffer" ELSE "declined"
                 /\ UNCHANGED <<clients,asked,bound>>
Offer(ok) == /\ request \in {"ask","awaitOffer"} /\ bound' = ok
             /\ UNCHANGED <<clients,asked,accepted,request>>
Report == /\ request = "awaitOffer" /\ request' = IF bound THEN "open" ELSE "pending"
          /\ UNCHANGED <<clients,asked,bound,accepted>>
Timeout == /\ request \in {"ask","awaitOffer"} /\ request' = IF accepted THEN "pending" ELSE "timeout"
           /\ UNCHANGED <<clients,asked,bound,accepted>>
Drop(p) == /\ clients' = clients \ {p}
           /\ request' = IF request = "ask" /\ asked = p THEN "offline" ELSE request
           /\ UNCHANGED <<asked,accepted,bound>>
Reset == /\ request \in {"open","pending","timeout","offline","declined"} /\ request' = "idle"
         /\ UNCHANGED <<clients,asked,accepted,bound>>
Next == Report \/ Timeout \/ Reset \/ (\E ok \in BOOLEAN : Offer(ok))
        \/ \E p \in Clients : Connect(p) \/ Ask(p) \/ Drop(p) \/ \E b \in BOOLEAN : Answer(p,b)
Spec == Init /\ [][Next]_vars
HonestOpen == request = "open" => accepted /\ bound
LiveAsk == request = "ask" => asked \in clients
=============================================================================
