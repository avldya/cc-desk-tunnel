---------------------------- MODULE TerminalCommands ----------------------------
\* Two connection names and two successive PTYs of one session. A text send and
\* its Enter are separate actions; CLI activity can change between them.
EXTENDS Naturals
CONSTANTS Peers, RecheckBeforeEnter
VARIABLES id, live, owner, activity, typing, delivered, wrongEnter, staleOpen
vars == <<id,live,owner,activity,typing,delivered,wrongEnter,staleOpen>>
Init == /\ id=0 /\ live=FALSE /\ owner="none" /\ activity="idle" /\ typing=0
        /\ delivered=FALSE /\ wrongEnter=FALSE /\ staleOpen=FALSE
Open(p,expected) ==
  /\ (expected=0 \/ (live /\ expected=id))
  /\ (live \/ id<2)
  /\ id'=IF live THEN id ELSE id+1
  /\ live'=TRUE /\ owner'=p /\ staleOpen'=(staleOpen \/ (~live /\ expected#0))
  /\ UNCHANGED <<activity,typing,delivered,wrongEnter>>
Close(expected) ==
  /\ IF live /\ id=expected THEN /\ live'=FALSE /\ owner'="none" /\ activity'="idle"
                            ELSE UNCHANGED <<live,owner,activity>>
  /\ UNCHANGED <<id,typing,delivered,wrongEnter,staleOpen>>
Type(expected) ==
  /\ live /\ expected=id /\ typing=0 /\ activity#"waiting"
  /\ typing'=id /\ delivered'=FALSE /\ UNCHANGED <<id,live,owner,activity,wrongEnter,staleOpen>>
Finish ==
  /\ typing#0 /\ typing'=0
  /\ delivered'=(live /\ id=typing /\ (~RecheckBeforeEnter \/ activity#"waiting"))
  /\ wrongEnter'=(wrongEnter \/ (delivered' /\ (~live \/ id#typing \/ activity="waiting")))
  /\ UNCHANGED <<id,live,owner,activity,staleOpen>>
Report(a) == /\ live /\ activity'=a /\ UNCHANGED <<id,live,owner,typing,delivered,wrongEnter,staleOpen>>
Next == Finish \/ (\E p \in Peers, expected \in 0..2 : Open(p,expected))
        \/ (\E expected \in 1..2 : Type(expected) \/ Close(expected))
        \/ \E a \in {"idle","working","waiting"} : Report(a)
Spec == Init /\ [][Next]_vars
OldIdCannotReopen == ~staleOpen
EnterAtPromptOnly == ~wrongEnter
=============================================================================
