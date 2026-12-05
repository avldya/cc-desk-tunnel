--------------------------- MODULE ComposerDelivery ---------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fixed
VARIABLES phase, msg, sent, request, decisions, expired, draft, disk, loaded, touched,
          ack, dirty, lost
D == INSTANCE Delivery WITH Messages <- {"m"}, Approvals <- {"a"}, Limit <- 1
ui == <<draft,disk,loaded,touched,ack,dirty,lost>>
vars == <<<<phase,msg,sent,request,decisions,expired>>,ui>>
Init == /\ D!Init /\ draft = "" /\ disk = "old" /\ loaded = FALSE /\ touched = FALSE
        /\ ack = FALSE /\ dirty = FALSE /\ lost = FALSE
Edit(v) == /\ draft' = v /\ touched' = TRUE /\ dirty' = ack
           /\ UNCHANGED <<<<phase,msg,sent,request,decisions,expired>>,disk,loaded,ack,lost>>
Hydrate == /\ ~loaded /\ loaded' = TRUE
           /\ draft' = IF (IF Fixed THEN touched ELSE draft # "") THEN draft ELSE disk
           /\ lost' = (lost \/ (touched /\ draft' # draft))
           /\ UNCHANGED <<<<phase,msg,sent,request,decisions,expired>>,disk,touched,ack,dirty>>
Flush == /\ loaded /\ disk' = draft /\ UNCHANGED <<<<phase,msg,sent,request,decisions,expired>>,draft,loaded,touched,ack,dirty,lost>>
Send == /\ draft # "" /\ D!Submit("m") /\ ack' = TRUE /\ dirty' = FALSE
        /\ UNCHANGED <<draft,disk,loaded,touched,lost>>
Reply == /\ ack /\ ack' = FALSE /\ draft' = IF Fixed /\ dirty THEN draft ELSE ""
         /\ lost' = (lost \/ (dirty /\ draft' # draft)) /\ touched' = TRUE
         /\ UNCHANGED <<<<phase,msg,sent,request,decisions,expired>>,disk,loaded,dirty>>
LostReply == /\ ack /\ ack' = FALSE /\ UNCHANGED <<<<phase,msg,sent,request,decisions,expired>>,draft,disk,loaded,touched,dirty,lost>>
SDK == /\ (D!Yield("m") \/ D!Observe("m") \/ D!Close \/ D!Ask("a") \/ D!Decide("a","denied"))
       /\ UNCHANGED ui
Next == Hydrate \/ Flush \/ Send \/ Reply \/ LostReply \/ SDK \/ \E v \in {"", "old", "new"} : Edit(v)
Spec == Init /\ [][Next]_vars
DraftPreserved == ~lost
Receipt == D!HonestReceipt /\ D!ClosedSettled
=============================================================================
