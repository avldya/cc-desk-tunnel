----------------------------- MODULE ShutdownQueue -----------------------------
EXTENDS Naturals, FiniteSets, Sequences
VARIABLES closing,bind,port,nextPort,check,notice,timer,closed,jobs,queue
L == INSTANCE Lifecycle
P == INSTANCE PluginQueue WITH Jobs <- {"hook","trial"}, Capacity <- 1, QueueLimit <- 1, SettleOnClose <- TRUE
resources == <<closing,bind,port,nextPort,check,notice,timer>>
plugins == <<closed,jobs,queue>>
vars == <<resources,plugins>>
Init == L!Init /\ P!Init
Stop == L!Stop /\ P!Shutdown
Bind == (L!Bound \/ L!BindFailed) /\ UNCHANGED plugins
CheckDone == L!Checked /\ UNCHANGED plugins
Released == L!Clean /\ UNCHANGED plugins
ExitJob == P!Complete /\ UNCHANGED resources
Next == Stop \/ Bind \/ CheckDone \/ Released \/ ExitJob
        \/ (L!StartCheck /\ UNCHANGED plugins)
        \/ (\E j \in {"hook","trial"}: P!Offer(j) /\ UNCHANGED resources)
        \/ (closing /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Bind) /\ WF_vars(CheckDone) /\ WF_vars(Released) /\ WF_vars(ExitJob)
Safety == closed=closing /\ P!WaitersReachable /\ L!Released /\ L!StoppedQuiet
Drains == closing ~> (bind="released" /\ check="idle" /\ P!Running={} /\ queue = <<>>)
=============================================================================
