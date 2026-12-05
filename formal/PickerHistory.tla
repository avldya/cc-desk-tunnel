----------------------------- MODULE PickerHistory -----------------------------
EXTENDS Naturals
CONSTANT Sessions, Fixed
VARIABLES link, selected, page, pending, sent, ack, applied, delivery,
          readFor, valid, previous, leaked
H == INSTANCE ClientHistory WITH Parts <- 2, Window <- 1, Nil <- "none"
ui == <<readFor,valid,previous,leaked>>
vars == <<<<link,selected,page,pending,sent,ack,applied,delivery>>,ui>>
Init == /\ H!Init /\ readFor = "none" /\ valid = FALSE /\ previous = "none" /\ leaked = FALSE
Pick(s) == /\ H!Select(s) /\ valid' = FALSE /\ UNCHANGED <<readFor,previous,leaked>>
Earlier == /\ link = "online" /\ selected \in Sessions /\ readFor = "none"
           /\ readFor' = selected /\ valid' = TRUE /\ UNCHANGED <<<<link,selected,page,pending,sent,ack,applied,delivery>>,previous,leaked>>
DiskMiss == /\ readFor # "none" /\ readFor' = "none"
            /\ IF ~Fixed \/ valid THEN /\ previous' = readFor /\ leaked' = (leaked \/ ~valid)
                                       ELSE UNCHANGED <<previous,leaked>>
            /\ valid' = FALSE /\ UNCHANGED <<link,selected,page,pending,sent,ack,applied,delivery>>
Lose == /\ H!Lose /\ valid' = FALSE /\ UNCHANGED <<readFor,previous,leaked>>
Reset == /\ H!Cancel /\ valid' = FALSE /\ UNCHANGED <<readFor,previous,leaked>>
Wire == /\ (H!Open \/ H!Ready \/ H!SendPart \/ H!Ack \/ H!Apply) /\ UNCHANGED ui
Next == Earlier \/ DiskMiss \/ Lose \/ Reset \/ Wire \/ \E s \in Sessions : Pick(s)
Spec == Init /\ [][Next]_vars
Owned == ~leaked
History == H!PageIdentity /\ H!WindowBound
=============================================================================
