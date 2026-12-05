---------------------------- MODULE ClientHistory ----------------------------
EXTENDS Naturals
CONSTANTS Sessions, Parts, Window, Nil
VARIABLES link, selected, page, pending, sent, ack, applied, delivery
vars == <<link,selected,page,pending,sent,ack,applied,delivery>>
Init == /\ link = "offline" /\ selected = Nil /\ page = Nil /\ pending = FALSE /\ sent = 0 /\ ack = 0
        /\ applied = Nil /\ delivery = "none"
Open == /\ link \in {"offline","retry"} /\ link' = "connecting"
        /\ UNCHANGED <<selected,page,pending,sent,ack,applied,delivery>>
Ready == /\ link = "connecting" /\ link' = "online"
         /\ UNCHANGED <<selected,page,pending,sent,ack,applied,delivery>>
Lose == /\ link # "offline" /\ link' \in {"offline","retry"} /\ pending' = FALSE
        /\ page' = Nil /\ sent' = 0 /\ ack' = 0
        /\ delivery' = IF delivery = "pending" THEN "interrupted" ELSE delivery
        /\ UNCHANGED <<selected,applied>>
Select(s) == /\ link = "online" /\ selected' = s /\ page' = s /\ pending' = TRUE
             /\ sent' = 0 /\ ack' = 0 /\ applied' = Nil /\ UNCHANGED <<delivery,link>>
SendPart == /\ pending /\ sent < Parts /\ sent - ack < Window /\ sent' = sent+1
            /\ UNCHANGED <<link,selected,page,pending,ack,applied,delivery>>
Ack == /\ pending /\ ack < sent /\ ack' = ack+1 /\ UNCHANGED <<link,selected,page,pending,sent,applied,delivery>>
Apply == /\ pending /\ ack = Parts /\ pending' = FALSE /\ applied' = page
         /\ UNCHANGED <<link,selected,page,sent,ack,delivery>>
Cancel == /\ pending /\ pending' = FALSE /\ page' = Nil /\ sent' = 0 /\ ack' = 0
          /\ UNCHANGED <<link,selected,applied,delivery>>
UserSend == /\ link = "online" /\ delivery # "pending" /\ delivery' = "pending"
            /\ UNCHANGED <<link,selected,page,pending,sent,ack,applied>>
Response == /\ delivery = "pending" /\ delivery' = "done"
            /\ UNCHANGED <<link,selected,page,pending,sent,ack,applied>>
Next == Open \/ Ready \/ Lose \/ SendPart \/ Ack \/ Apply \/ Cancel \/ UserSend \/ Response
        \/ \E s \in Sessions : Select(s)
Spec == Init /\ [][Next]_vars
PageIdentity == (pending => link = "online" /\ page = selected) /\ (applied # Nil => applied = selected)
WindowBound == ack <= sent /\ sent <= Parts /\ sent - ack <= Window
NoPendingOffline == delivery = "pending" => link = "online"
NoSilentReplay == [][(delivery = "interrupted" /\ link # "online") => delivery' = "interrupted"]_vars
=============================================================================
