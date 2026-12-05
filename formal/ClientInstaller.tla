----------------------------- MODULE ClientInstaller -----------------------------
EXTENDS Naturals
VARIABLES phase,pointed,verified,attempts,boot,healthy,client,platform,others,checked,receipt,app,previous
R == INSTANCE Release
server == <<phase,pointed,verified,attempts,boot,healthy>>
ui == <<client,platform,others,checked,receipt,app,previous>>
vars == <<server,ui>>
Init == /\ R!Init /\ client="idle" /\ platform \in {"windows","mac","linux"}
        /\ others \in BOOLEAN /\ checked=FALSE /\ receipt=FALSE /\ app="old" /\ previous=FALSE
Offer == /\ client="idle" /\ platform # "linux" /\ healthy /\ client'="download"
         /\ UNCHANGED <<server,platform,others,checked,receipt,app,previous>>
Verify == /\ client="download" /\ client'="prepare" /\ checked'=TRUE
          /\ UNCHANGED <<server,platform,others,receipt,app,previous>>
Cancel == /\ client \in {"download","prepare","closing"} /\ client'="idle" /\ checked'=FALSE
          /\ UNCHANGED <<server,platform,others,receipt,app,previous>>
Prepare == /\ client="prepare" /\ client'="closing" /\ UNCHANGED <<server,platform,others,checked,receipt,app,previous>>
QuitOthers == /\ client="closing" /\ others /\ others'=FALSE /\ UNCHANGED <<server,client,platform,checked,receipt,app,previous>>
Handoff == /\ client="closing" /\ ~others /\ checked /\ client'=IF platform="mac" THEN "awaitReady" ELSE "installer"
           /\ app'="candidate" /\ previous'=(platform="mac") /\ UNCHANGED <<server,platform,others,checked,receipt>>
Ready == /\ client \in {"awaitReady","installer"} /\ receipt'=TRUE /\ client'="done"
         /\ UNCHANGED <<server,platform,others,checked,app,previous>>
Rollback == /\ client="awaitReady" /\ previous /\ client'="failed" /\ app'="old"
            /\ UNCHANGED <<server,platform,others,checked,receipt,previous>>
Next == Offer \/ Verify \/ Cancel \/ Prepare \/ QuitOthers \/ Handoff \/ Ready \/ Rollback \/ (R!Next /\ UNCHANGED ui)
Spec == Init /\ [][Next]_vars
SafeInstall == app="candidate" => checked /\ ~others
Ack == client="done" => receipt
=============================================================================
