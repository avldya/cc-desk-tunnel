------------------------------ MODULE WebAccess ------------------------------
EXTENDS FiniteSets, Naturals
CONSTANT Browsers
VARIABLES enabled, pending, sessions, sockets, totp, used
vars == <<enabled, pending, sessions, sockets, totp, used>>
Init == /\ enabled = FALSE /\ pending = {} /\ sessions = {} /\ sockets = {}
        /\ totp = "off" /\ used = FALSE
\* pending represents bodies that still belong to the current settings. Settings
\* replacement invalidates their capability to commit. A disabled entry retains cookies.
Settings(on,moved) ==
  /\ enabled' = on /\ pending' = {}
  /\ sessions' = IF moved THEN {} ELSE sessions
  /\ sockets' = IF moved \/ ~on THEN {} ELSE sockets
  /\ UNCHANGED <<totp, used>>
Begin(b) == /\ enabled /\ pending' = pending \cup {b}
            /\ UNCHANGED <<enabled,sessions,sockets,totp,used>>
Finish(b,proved) ==
  /\ enabled /\ b \in pending /\ pending' = pending \ {b}
  /\ IF proved /\ (totp # "on" \/ ~used)
     THEN /\ sessions' = sessions \cup {b} /\ used' = (totp = "on")
     ELSE UNCHANGED <<sessions,used>>
  /\ UNCHANGED <<enabled,sockets,totp>>
Attach(b) == /\ enabled /\ b \in sessions /\ sockets' = sockets \cup {b}
             /\ UNCHANGED <<enabled,pending,sessions,totp,used>>
Revoke(b) == /\ sessions' = sessions \ {b} /\ sockets' = sockets \ {b}
             /\ UNCHANGED <<enabled,pending,totp,used>>
Setup == /\ totp # "on" /\ totp' = "pending"
         /\ UNCHANGED <<enabled,pending,sessions,sockets,used>>
Factor(next, keep) ==
  /\ (next = "on" => totp = "pending") /\ totp' = next /\ used' = (next = "on")
  /\ sessions' = sessions \cap keep /\ sockets' = sockets \cap keep
  /\ UNCHANGED <<enabled,pending>>
Tick == /\ used' = FALSE /\ UNCHANGED <<enabled,pending,sessions,sockets,totp>>
Next == Setup \/ Tick \/ (\E on,moved \in BOOLEAN : Settings(on,moved))
        \/ (\E n \in {"off","on"}, keep \in SUBSET Browsers : Cardinality(keep) <= 1 /\ Factor(n,keep))
        \/ \E b \in Browsers : Begin(b) \/ Attach(b) \/ Revoke(b) \/ \E ok \in BOOLEAN : Finish(b,ok)
Spec == Init /\ [][Next]_vars
Authorized == sockets \subseteq sessions /\ (~enabled => sockets = {})
ProofAtCommit == [][sessions' \ sessions # {} => enabled /\ sessions' \ sessions \subseteq pending
                                     /\ (totp # "on" \/ ~used)]_vars
=============================================================================
