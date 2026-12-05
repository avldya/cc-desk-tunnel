----------------------------- MODULE AccountLogin -----------------------------
CONSTANTS Peers, Nil
VARIABLES connected, phase, initiator, submitter, recipient
vars == <<connected,phase,initiator,submitter,recipient>>
Init == /\ connected = {} /\ phase = "idle" /\ initiator = Nil /\ submitter = Nil /\ recipient = Nil
Connect(p) == /\ connected' = connected \cup {p} /\ UNCHANGED <<phase,initiator,submitter,recipient>>
Drop(p) == /\ connected' = connected \ {p} /\ UNCHANGED <<phase,initiator,submitter,recipient>>
Begin(p) == /\ p \in connected /\ phase = "idle" /\ phase' = "waiting" /\ initiator' = p
            /\ recipient' = Nil /\ submitter' = Nil /\ UNCHANGED connected
Code(p) == /\ p \in connected /\ phase = "waiting" /\ submitter' = p
           /\ UNCHANGED <<connected,phase,initiator,recipient>>
Cancel == /\ phase = "waiting" /\ phase' = "cancelled" /\ UNCHANGED <<connected,initiator,submitter,recipient>>
Exit(ok) == /\ phase # "idle" /\ phase' = "idle"
            /\ recipient' = IF ok /\ phase = "waiting" /\ initiator \in connected THEN initiator ELSE Nil
            /\ UNCHANGED <<connected,initiator,submitter>>
Next == Cancel \/ (\E ok \in BOOLEAN : Exit(ok))
        \/ \E p \in Peers : Connect(p) \/ Drop(p) \/ Begin(p) \/ Code(p)
Spec == Init /\ [][Next]_vars
TokenRecipient == recipient = Nil \/ recipient = initiator
CancelledDiscarded == [][phase = "cancelled" => recipient' = Nil]_vars
=============================================================================
