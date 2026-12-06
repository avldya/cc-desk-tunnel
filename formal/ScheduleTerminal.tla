---------------------------- MODULE ScheduleTerminal ----------------------------
EXTENDS Naturals
VARIABLES rule,pending,progress,live,terminal,activity,screen,result,route
S == INSTANCE Schedules
task == <<rule,pending,progress,live>>
device == <<terminal,activity,screen>>
vars == <<task,device,result,route>>
Init == /\ S!Init /\ terminal=FALSE /\ activity="idle" /\ screen="empty"
        /\ result="none" /\ route="none"
Device == /\ terminal' \in BOOLEAN /\ screen' \in {"empty","draft","menu"}
          /\ activity' \in {"idle","working","waiting"} /\ UNCHANGED <<task,result,route>>
Start == /\ S!Start /\ result'=IF terminal /\ activity#"idle" THEN "due" ELSE "pending"
         /\ route'=IF terminal THEN "terminal" ELSE "message"
         /\ UNCHANGED device
Dispatch == /\ result="pending"
            /\ result'=IF route="terminal"
                       THEN IF terminal /\ activity#"waiting" /\ screen="empty" THEN "sent" ELSE "due"
                       ELSE IF terminal THEN "due" ELSE "sent"
            /\ UNCHANGED <<task,device,route>>
Reply == /\ result \in {"sent","due"} /\ S!Finish(result) /\ result'="none"
         /\ route'="none" /\ UNCHANGED device
Edit == /\ (\E r \in {"A","B","absent"} : S!Replace(r)) /\ UNCHANGED <<device,result,route>>
Next == Device \/ Start \/ Dispatch \/ Reply \/ Edit \/ (S!Toggle /\ UNCHANGED <<device,result,route>>)
Spec == Init /\ [][Next]_vars
NoPhantom == S!NoPhantom
IgnoreObsolete == S!OldResultIgnored
NoBusyDispatch == [][(result="pending" /\ result'="sent" /\ route="terminal") =>
                    terminal /\ activity#"waiting" /\ screen="empty"]_vars
=============================================================================
