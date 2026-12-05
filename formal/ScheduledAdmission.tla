--------------------------- MODULE ScheduledAdmission ---------------------------
EXTENDS Naturals, FiniteSets
VARIABLES rule,pending,progress,live,run,terminal,mutation,account,upgrade,accepted
S == INSTANCE Schedules
A == INSTANCE Admission WITH Sessions <- {"s"}, Capacity <- 1
schedule == <<rule,pending,progress,live>>
service == <<run,terminal,mutation,account,upgrade>>
vars == <<schedule,service,accepted>>
Init == S!Init /\ A!Init /\ accepted=FALSE
Dispatch == /\ S!Start /\ A!Start("s") /\ accepted'=TRUE
Unavailable == /\ S!Start /\ ~ENABLED A!Start("s") /\ accepted'=FALSE /\ UNCHANGED service
Reply == /\ S!Finish(IF accepted THEN "sent" ELSE "due") /\ UNCHANGED <<service,accepted>>
Edit == /\ (S!Toggle \/ \E r \in {"A","B","absent"} : S!Replace(r)) /\ UNCHANGED <<service,accepted>>
Work == /\ A!Next /\ UNCHANGED <<schedule,accepted>>
Next == Dispatch \/ Unavailable \/ Reply \/ Edit \/ Work
Spec == Init /\ [][Next]_vars
SchedulesSafe == S!NoPhantom /\ A!Exclusive /\ A!AccountAlone
NoLateSend == [][(upgrade="installing" /\ run["s"]="none") => run'["s"]="none"]_vars
ObsoleteQuiet == [][(pending="obsolete" /\ pending'="none") => progress'=progress]_vars
=============================================================================
