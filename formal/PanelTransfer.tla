----------------------------- MODULE PanelTransfer -----------------------------
EXTENDS Integers
CONSTANT Fixed
VARIABLES size,dest,policy,phase,stop,staged,place,readAt,fresh,view,wrong,row
F == INSTANCE FileCopy
ui == <<place,readAt,fresh,view,wrong,row>>
vars == <<<<size,dest,policy,phase,stop,staged>>,ui>>
Init == /\ F!Init /\ place = "local" /\ readAt = "none" /\ fresh = FALSE
        /\ view = "none" /\ wrong = FALSE /\ row = "running"
Go(p) == /\ place' = p /\ view' = "none" /\ fresh' = FALSE /\ UNCHANGED <<<<size,dest,policy,phase,stop,staged>>,readAt,wrong,row>>
Preview == /\ readAt = "none" /\ readAt' = place /\ fresh' = TRUE
           /\ UNCHANGED <<<<size,dest,policy,phase,stop,staged>>,place,view,wrong,row>>
Show == /\ readAt # "none" /\ readAt' = "none" /\ fresh' = FALSE
        /\ view' = IF fresh \/ ~Fixed THEN readAt ELSE view
        /\ wrong' = (wrong \/ (~fresh /\ ~Fixed))
        /\ UNCHANGED <<<<size,dest,policy,phase,stop,staged>>,place,row>>
Transfer == /\ (F!Inspect \/ F!Stage \/ F!Complete \/ F!Abort \/ F!Fail) /\ UNCHANGED ui
Report == /\ F!Done /\ row = "running" /\ row' = CASE phase = "failed" -> IF stop THEN "cancelled" ELSE "failed"
                                                  [] OTHER -> "done"
          /\ UNCHANGED <<<<size,dest,policy,phase,stop,staged>>,place,readAt,fresh,view,wrong>>
Next == Preview \/ Show \/ Transfer \/ Report \/ \E p \in {"local","device"} : Go(p)
Spec == Init /\ [][Next]_vars /\ WF_vars(F!AbortCleanup /\ UNCHANGED ui) /\ WF_vars(Report)
ViewOwned == ~wrong /\ (view = "none" \/ view = place)
Accurate == F!HonestCopy /\ (row = "done" => phase \in {"done","skipped"})
Reported == F!Done ~> row # "running"
=============================================================================
