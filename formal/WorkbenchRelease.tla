------------------------- MODULE WorkbenchRelease -------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Sessions
VARIABLES phase, pointed, verified, attempts, boot, healthy, run, terminal, mutation,
          account, upgrade, link, selected, page, pending, sent, ack, applied, delivery
R == INSTANCE Release
A == INSTANCE Admission WITH Capacity <- 1
H == INSTANCE ClientHistory WITH Parts <- 2, Window <- 1, Nil <- "none"
vars == <<<<phase,pointed,verified,attempts,boot,healthy>>,<<run,terminal,mutation,account,upgrade>>,<<link,selected,page,pending,sent,ack,applied,delivery>>>>
Init == R!Init /\ A!Init /\ H!Init
IdleService == /\ healthy /\ link = "online"
Client == /\ UNCHANGED <<<<run,terminal,mutation,account,upgrade>>,<<phase,pointed,verified,attempts,boot,healthy>>>>
          /\ (H!Open \/ (healthy /\ H!Ready) \/ H!Lose \/ H!Cancel \/ H!Apply \/
           H!Ack \/ H!SendPart \/ H!Response \/ \E s \in Sessions : H!Select(s))
Send(s) == /\ IdleService /\ selected = s /\ H!UserSend /\ A!Start(s) /\ UNCHANGED <<phase,pointed,verified,attempts,boot,healthy>>
Admission == /\ IdleService /\ UNCHANGED <<<<phase,pointed,verified,attempts,boot,healthy>>,<<link,selected,page,pending,sent,ack,applied,delivery>>>>
             /\ (A!Account \/ \E s \in Sessions : A!Open(s) \/ A!Change(s) \/ A!ForkIdle(s) \/ A!EndMutation(s) \/
                                                   A!StepRun(s) \/ A!StepTerminal(s) \/ A!ReadStatus(s))
Check == /\ healthy /\ (R!Check \/ R!Found) /\ UNCHANGED <<<<run,terminal,mutation,account,upgrade>>,<<link,selected,page,pending,sent,ack,applied,delivery>>>>
Install == /\ IdleService /\ R!Install /\ (\E force \in BOOLEAN : A!Install(force)) /\ UNCHANGED <<link,selected,page,pending,sent,ack,applied,delivery>>
Progress == /\ (R!Downloaded \/ R!Publish) /\ UNCHANGED <<<<run,terminal,mutation,account,upgrade>>,<<link,selected,page,pending,sent,ack,applied,delivery>>>>
Failure == /\ R!Failure /\ A!InstallFailed /\ UNCHANGED <<link,selected,page,pending,sent,ack,applied,delivery>>
Restart == /\ R!Boot /\ run' = [s \in Sessions |-> "none"] /\ terminal' = run' /\ mutation' = run'
           /\ account' = "none" /\ upgrade' = "normal" /\ (IF link = "offline" THEN UNCHANGED <<link,selected,page,pending,sent,ack,applied,delivery>> ELSE H!Lose)
Listen == /\ R!Listen /\ UNCHANGED <<<<link,selected,page,pending,sent,ack,applied,delivery>>,<<run,terminal,mutation,account,upgrade>>>>
Next == Client \/ Admission \/ Check \/ Install \/ Progress \/ Failure \/ Restart \/ Listen
        \/ \E s \in Sessions : Send(s)
Spec == Init /\ [][Next]_vars
UpgradeAgrees == (phase \in {"downloading","preparing","restarting"}) <=> (upgrade = "installing")
OfflineBoot == ~healthy => link # "online" /\ A!Live(run) = {} /\ A!Live(terminal) = {}
Safety == R!OnlyVerified /\ A!Exclusive /\ A!WithinCapacity /\ H!NoPendingOffline /\ H!PageIdentity
=============================================================================
