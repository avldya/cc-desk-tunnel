------------------------------ MODULE Recovery ------------------------------
EXTENDS FiniteSets
CONSTANTS Messages, Tools
VARIABLES service, active, native, message, tool
vars == <<service,active,native,message,tool>>
Init == /\ service = "up" /\ active = TRUE /\ native \in BOOLEAN
        /\ message \in [Messages -> {"submitted","queued","received"}]
        /\ tool \in [Tools -> {"pending","completed","denied"}]
Crash == /\ service' = "down" /\ UNCHANGED <<active,native,message,tool>>
Boot == /\ service = "down" /\ service' = IF active THEN "recover" ELSE "up"
        /\ UNCHANGED <<active,native,message,tool>>
SettleMsg(m) ==
  /\ service = "recover" /\ message[m] \in {"submitted","queued"}
  /\ message' = [message EXCEPT ![m] = IF @ = "queued" THEN "unconfirmed" ELSE "not_sent"]
  /\ UNCHANGED <<service,active,native,tool>>
SettleTool(t) ==
  /\ service = "recover" /\ tool[t] = "pending"
  /\ tool' = [tool EXCEPT ![t] = IF native THEN "unknown" ELSE "cancelled"]
  /\ UNCHANGED <<service,active,native,message>>
Settled == /\ \A m \in Messages : message[m] \notin {"submitted","queued"}
           /\ \A t \in Tools : tool[t] # "pending"
ResumeService == /\ service = "recover" /\ Settled /\ active' = FALSE /\ service' = "up"
                 /\ UNCHANGED <<native,message,tool>>
Next == Crash \/ Boot \/ ResumeService \/ (\E m \in Messages : SettleMsg(m)) \/ \E t \in Tools : SettleTool(t)
Spec == Init /\ [][Next]_vars
NoWorkLostFromLedger == ~active => Settled
NoInventedResult == [][(\A t \in Tools : tool[t] # "pending" => tool'[t] = tool[t]) /\
                      (\A m \in Messages : message[m] = "received" => message'[m] = "received")]_vars
=============================================================================
