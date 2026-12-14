--------------------------- MODULE QueueDelivery ---------------------------
\* A single acknowledged draft; distinguish the durable queue and event log
\* from the transaction and its post-commit notification. A retry of the
\* identical input may succeed without another write. External execution is
\* outside this model; a recorded input is never replayed on restart.
EXTENDS Naturals
CONSTANT Atomic
VARIABLES queued, records, phase, paused, announced
vars == <<queued, records, phase, paused, announced>>
Init == /\ queued = TRUE /\ records = 0 /\ phase = "idle"
        /\ paused = FALSE /\ announced = FALSE
Begin == /\ phase = "idle" /\ queued /\ ~paused
         /\ phase' = "writing" /\ queued' = Atomic
         /\ UNCHANGED <<records, paused, announced>>
Commit == /\ phase = "writing" /\ phase' = "committed"
          /\ records' = records + 1 /\ queued' = FALSE
          /\ UNCHANGED <<paused, announced>>
Publish == /\ phase = "committed" /\ phase' = "idle" /\ announced' = TRUE
           /\ UNCHANGED <<queued, records, paused>>
Restart == /\ phase' = "idle" /\ paused' = queued
           /\ UNCHANGED <<queued, records, announced>>
Resume == /\ paused /\ paused' = FALSE /\ UNCHANGED <<queued, records, phase, announced>>
Retry == /\ phase = "idle" /\ (queued \/ records > 0) /\ UNCHANGED vars
Next == Begin \/ Commit \/ Publish \/ Restart \/ Resume \/ Retry
Spec == Init /\ [][Next]_vars
DraftPreserved == phase # "writing" => (queued \/ records = 1)
OneOwner == records <= 1 /\ (queued => records = 0)
PublishAfterCommit == announced => records = 1
PausedCannotAdvance == [][paused => records' = records]_vars
=============================================================================
