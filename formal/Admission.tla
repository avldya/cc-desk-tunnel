----------------------------- MODULE Admission -----------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Sessions, Capacity
VARIABLES run, terminal, mutation, account, upgrade
vars == <<run, terminal, mutation, account, upgrade>>
None == "none"
Live(f) == {s \in Sessions : f[s] # None}
Working == {s \in Sessions : run[s] \in {"turn", "approval"} \/
                             terminal[s] \in {"opening", "working", "waiting"}}
Init == /\ run = [s \in Sessions |-> None] /\ terminal = run /\ mutation = run
        /\ account = None /\ upgrade = "normal"
Admit == account = None /\ upgrade = "normal"
Room == Cardinality(Live(run)) + Cardinality(Live(terminal)) < Capacity
Free(s) == run[s] = None /\ terminal[s] = None /\ mutation[s] = None

Start(s) ==  \* message.send, run.continue, session.compact, idle timer
  /\ Admit /\ Room /\ Free(s) /\ Live(mutation) = {}
  /\ run' = [run EXCEPT ![s] = "turn"] /\ UNCHANGED <<terminal, mutation, account, upgrade>>
Open(s) ==
  /\ Admit /\ Room /\ Free(s) /\ Live(mutation) = {}
  /\ terminal' = [terminal EXCEPT ![s] = "opening"]
  /\ UNCHANGED <<run, mutation, account, upgrade>>
Change(s) ==  \* rename, fork, delete
  /\ Admit /\ Live(run) \cup Live(terminal) \cup Live(mutation) = {}
  /\ mutation' = [mutation EXCEPT ![s] = "change"]
  /\ UNCHANGED <<run, terminal, account, upgrade>>
ForkIdle(s) ==
  /\ Admit /\ Live(run) = {} /\ Live(mutation) = {} /\ Live(terminal) = {s}
  /\ terminal[s] = "idle" /\ mutation' = [mutation EXCEPT ![s] = "fork"]
  /\ UNCHANGED <<run, terminal, account, upgrade>>
ReadStatus(s) ==  \* a separate status process can read a held terminal without resuming it
  /\ Admit /\ Live(run) = {} /\ Live(mutation) = {}
  /\ mutation' = [mutation EXCEPT ![s] = "status"]
  /\ UNCHANGED <<run, terminal, account, upgrade>>
StepRun(s) ==
  /\ run[s] # None
  /\ \E new \in {None, "turn", "background", "approval"} :
       run' = [run EXCEPT ![s] = new]
  /\ UNCHANGED <<terminal, mutation, account, upgrade>>
StepTerminal(s) ==
  /\ terminal[s] # None
  /\ \E new \in {None, "idle", "working", "waiting"} : terminal' = [terminal EXCEPT ![s] = new]
  /\ UNCHANGED <<run, mutation, account, upgrade>>
EndMutation(s) ==
  /\ mutation[s] # None /\ mutation' = [mutation EXCEPT ![s] = None]
  /\ UNCHANGED <<run, terminal, account, upgrade>>
Account ==
  /\ IF account = None
        THEN /\ Admit /\ Live(run) \cup Live(terminal) \cup Live(mutation) = {}
             /\ account' \in {"login", "logout", "token"}
        ELSE account' \in (IF account = "login" THEN {None, "logout"} ELSE {None})
  /\ UNCHANGED <<terminal, mutation, run, upgrade>>
Install(force) ==
  /\ upgrade = "normal" /\ (force \/ (Working = {} /\ Live(mutation) = {} /\ account = None))
  /\ upgrade' = "installing" /\ UNCHANGED <<terminal, mutation, run, account>>
InstallFailed == /\ upgrade = "installing" /\ upgrade' = "normal"
                 /\ UNCHANGED <<terminal, mutation, run, account>>
Next == Account \/ Install(TRUE) \/ Install(FALSE) \/ InstallFailed
        \/ \E s \in Sessions : Start(s) \/ Open(s) \/ Change(s) \/ ForkIdle(s) \/ ReadStatus(s)
                                \/ EndMutation(s) \/ StepRun(s) \/ StepTerminal(s)
Spec == Init /\ [][Next]_vars
Exclusive == Live(run) \cap Live(terminal) = {} /\
             \A s \in Live(mutation) : run[s] = None /\ (mutation[s] \in {"status","fork"} \/ terminal[s] = None)
WithinCapacity == Cardinality(Live(run)) + Cardinality(Live(terminal)) <= Capacity
AccountAlone == account # None => Live(run) \cup Live(terminal) \cup Live(mutation) = {}
NoLateStart == [][upgrade = "installing" =>
                   Live(run') \subseteq Live(run) /\ Live(terminal') \subseteq Live(terminal) /\
                   Live(mutation') \subseteq Live(mutation) /\ (account = None => account' = None)]_vars
=============================================================================
