------------------------------ MODULE Delivery ------------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Messages, Approvals, Limit
VARIABLES phase, msg, sent, request, decisions, expired
vars == <<phase, msg, sent, request, decisions, expired>>
Init == /\ phase = "open" /\ msg = [m \in Messages |-> "new"] /\ sent = {}
        /\ request = [a \in Approvals |-> "new"] /\ decisions = {} /\ expired = 0
Submit(m) == /\ phase = "open" /\ msg[m] = "new" /\ msg' = [msg EXCEPT ![m] = "submitted"]
             /\ expired' = 0 /\ UNCHANGED <<phase, sent, request, decisions>>
Yield(m) == /\ phase # "closed" /\ msg[m] = "submitted"
            /\ msg' = [msg EXCEPT ![m] = "queued"] /\ sent' = sent \cup {m}
            /\ UNCHANGED <<phase, request, decisions, expired>>
Observe(m) == /\ msg[m] = "queued" /\ msg' = [msg EXCEPT ![m] = "received"]
              /\ UNCHANGED <<phase, sent, request, decisions, expired>>
Seal == /\ phase = "open" /\ phase' = "sealed" /\ UNCHANGED <<msg, sent, request, decisions, expired>>
Ask(a) == /\ phase = "open" /\ request[a] = "new"
          /\ request' = [request EXCEPT ![a] = IF expired >= Limit THEN "denied" ELSE "timed"]
          /\ decisions' = IF expired >= Limit THEN decisions \cup {a} ELSE decisions
          /\ UNCHANGED <<msg, sent, expired, phase>>
Hold(a) == /\ request[a] = "timed" /\ request' = [request EXCEPT ![a] = "held"]
           /\ expired' = 0 /\ UNCHANGED <<msg, sent, decisions, phase>>
Decide(a, result) ==
  /\ request[a] \in {"timed","held"} /\ (result = "expired" => request[a] = "timed")
  /\ request' = [request EXCEPT ![a] = result] /\ decisions' = decisions \cup {a}
  /\ expired' = IF result = "expired" THEN expired + 1 ELSE
                    IF request[a] = "timed" THEN 0 ELSE expired
  /\ UNCHANGED <<msg, sent, phase>>
Close == /\ phase # "closed" /\ phase' = "closed"
         /\ msg' = [m \in Messages |-> CASE msg[m] = "submitted" -> "not_sent"
                                      [] msg[m] = "queued" -> "unconfirmed" [] OTHER -> msg[m]]
         /\ request' = [a \in Approvals |-> IF request[a] \in {"held","timed"} THEN "denied" ELSE request[a]]
         /\ decisions' = decisions \cup {a \in Approvals : request[a] \in {"held","timed"}}
         /\ UNCHANGED <<sent, expired>>
Next == Seal \/ Close \/ (phase = "closed" /\ UNCHANGED vars)
        \/ (\E m \in Messages : Submit(m) \/ Yield(m) \/ Observe(m))
        \/ \E a \in Approvals : Ask(a) \/ Hold(a) \/ \E r \in {"allowed","denied","expired"} : Decide(a,r)
Spec == Init /\ [][Next]_vars
HonestReceipt == \A m \in Messages : (msg[m] \in {"queued","received","unconfirmed"}) <=> m \in sent
ClosedSettled == phase = "closed" =>
    /\ \A m \in Messages : msg[m] \notin {"submitted","queued"}
    /\ \A a \in Approvals : request[a] \notin {"held","timed"}
FinalDecision == [][\A a \in decisions : request'[a] = request[a]]_vars
=============================================================================
