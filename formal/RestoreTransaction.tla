-------------------------- MODULE RestoreTransaction --------------------------
EXTENDS FiniteSets
CONSTANT Entries, Fixed
VARIABLES phase,oldLive,newLive,oldDir,newDir,serving,wasUp,safety
vars == <<phase,oldLive,newLive,oldDir,newDir,serving,wasUp,safety>>
Init == /\ phase = "ready" /\ oldLive = Entries /\ newLive = {} /\ oldDir = {}
        /\ newDir = {} /\ serving \in BOOLEAN /\ wasUp = serving /\ safety = FALSE
Stage == /\ phase = "ready" /\ phase' = "saving" /\ serving' = FALSE /\ safety' = TRUE
         /\ newDir' = Entries /\ UNCHANGED <<oldLive,newLive,oldDir,wasUp>>
Save(e) == /\ phase = "saving" /\ e \in oldLive /\ oldLive' = oldLive \ {e} /\ oldDir' = oldDir \cup {e}
           /\ UNCHANGED <<phase,newLive,newDir,serving,wasUp,safety>>
Install == /\ phase = "saving" /\ oldLive = {} /\ phase' = "installing"
           /\ UNCHANGED <<oldLive,newLive,oldDir,newDir,serving,wasUp,safety>>
Move(e) == /\ phase = "installing" /\ e \in newDir /\ newDir' = newDir \ {e} /\ newLive' = newLive \cup {e}
           /\ UNCHANGED <<phase,oldLive,oldDir,serving,wasUp,safety>>
Boot == /\ phase = "installing" /\ newDir = {} /\ phase' = "testing" /\ serving' = TRUE
        /\ UNCHANGED <<oldLive,newLive,oldDir,newDir,wasUp,safety>>
Healthy == /\ phase = "testing" /\ phase' = "committed" /\ oldDir' = {}
           /\ UNCHANGED <<oldLive,newLive,newDir,serving,wasUp,safety>>
Interrupted == /\ phase \in {"saving","installing","testing"}
               /\ phase' = IF ~Fixed THEN "abandoned" ELSE
                            IF phase = "saving" THEN "undoOld" ELSE "undoNew"
               /\ serving' = FALSE /\ UNCHANGED <<oldLive,newLive,oldDir,newDir,wasUp,safety>>
UndoNew ==
  /\ phase = "undoNew"
  /\ IF newLive = {}
     THEN /\ phase' = "undoOld" /\ UNCHANGED <<newLive,newDir>>
     ELSE \E e \in newLive : /\ newLive' = newLive \ {e} /\ newDir' = newDir \cup {e} /\ UNCHANGED phase
  /\ UNCHANGED <<oldLive,oldDir,serving,wasUp,safety>>
UndoOld == /\ phase = "undoOld" /\ oldDir # {}
           /\ \E e \in oldDir : /\ oldDir' = oldDir \ {e} /\ oldLive' = oldLive \cup {e}
           /\ UNCHANGED <<phase,newLive,newDir,serving,wasUp,safety>>
Restored == /\ phase = "undoOld" /\ oldDir = {} /\ phase' = "rolledBack" /\ serving' = wasUp
            /\ newDir' = {} /\ UNCHANGED <<oldLive,newLive,oldDir,wasUp,safety>>
Next == Stage \/ Install \/ Boot \/ Healthy \/ Interrupted \/ UndoNew \/ UndoOld \/ Restored
        \/ (\E e \in Entries : Save(e) \/ Move(e))
        \/ (phase \in {"committed","rolledBack","abandoned"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(UndoNew) /\ WF_vars(UndoOld) /\ WF_vars(Restored)
WholeData == serving => (oldLive = Entries /\ newLive = {}) \/ (newLive = Entries /\ oldLive = {})
OriginalRecoverable == phase # "committed" => oldLive \cup oldDir = Entries
RolledBack == phase = "rolledBack" => oldLive = Entries /\ newLive = {} /\ serving = wasUp
Recovery == (phase \in {"undoNew","undoOld","abandoned"}) ~> (phase = "rolledBack")
=============================================================================
