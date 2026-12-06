----------------------------- MODULE CliInstall -----------------------------
\* One POSIX installer invocation with a previously installed CLI. Each copy or
\* rename can fail; the restoration rename assumes the filesystem accepts writes.
VARIABLES phase, target, stage, saved, desktopLink, link
vars == <<phase,target,stage,saved,desktopLink,link>>
Init == /\ phase="copy" /\ target="old" /\ stage="empty" /\ saved=FALSE
        /\ desktopLink \in BOOLEAN /\ link=IF desktopLink THEN "desktop" ELSE "standalone"
Copy == /\ phase="copy" /\ phase' \in {"copied","failed"}
        /\ stage'=IF phase'="copied" THEN "complete" ELSE "empty"
        /\ UNCHANGED <<target,saved,desktopLink,link>>
Save == /\ phase="copied" /\ phase' \in {"saved","failed"}
        /\ saved'=(phase'="saved") /\ target'=IF saved' THEN "empty" ELSE target
        /\ stage'=(IF saved' THEN stage ELSE "empty") /\ UNCHANGED <<desktopLink,link>>
Activate == /\ phase="saved" /\ phase' \in {"active","rollback"}
            /\ target'=IF phase'="active" THEN "new" ELSE target
            /\ stage'="empty" /\ UNCHANGED <<saved,desktopLink,link>>
Rollback == /\ phase="rollback" /\ phase'="failed" /\ target'="old" /\ saved'=FALSE
            /\ UNCHANGED <<stage,desktopLink,link>>
Finish == /\ phase="active" /\ phase'="done" /\ saved'=FALSE
          /\ link'=(IF desktopLink THEN "desktop" ELSE "standalone") /\ UNCHANGED <<target,stage,desktopLink>>
Next == Copy \/ Save \/ Activate \/ Rollback \/ Finish \/ (phase \in {"done","failed"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Rollback)
CompleteTarget == (phase="failed" => target="old") /\ (phase="done" => target="new")
KeepDesktop == desktopLink => link="desktop"
Recovery == (phase="rollback") ~> (phase="failed")
=============================================================================
