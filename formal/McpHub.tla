------------------------------- MODULE McpHub -------------------------------
EXTENDS FiniteSets, Naturals
CONSTANT Processes
VARIABLES roles, vote, upstream, gen
vars == <<roles,vote,upstream,gen>>
Init == /\ roles = [p \in Processes |-> "starting"] /\ vote = {}
        /\ upstream = [p \in Processes |-> "idle"] /\ gen = {}
Owners == {p \in Processes : roles[p] = "holder"}
Local(p) == roles[p] \in {"local","holder"}
Elect(p) == /\ roles[p] = "starting"
            /\ \E r \in {"local","holder","handshake"} :
              /\ (r = "holder" => Owners = {}) /\ (r = "handshake" => Owners # {})
              /\ roles' = [roles EXCEPT ![p] = r]
            /\ UNCHANGED <<vote,upstream,gen>>
Verify(p) == /\ roles[p] = "handshake" /\ Owners # {} /\ roles' = [roles EXCEPT ![p] = "borrower"]
             /\ UNCHANGED <<vote,upstream,gen>>
Lost(p) == /\ roles[p] \in {"borrower","handshake"} /\ roles' = [roles EXCEPT ![p] = "starting"]
           /\ UNCHANGED <<vote,upstream,gen>>
Eager(p) == /\ roles[p] # "closed"
            /\ vote' = IF p \in vote THEN vote \ {p} ELSE vote \cup {p}
            /\ UNCHANGED <<roles,upstream,gen>>
Start(p) == /\ Local(p) /\ upstream[p] \in {"idle","error"}
            /\ upstream' = [upstream EXCEPT ![p] = "connecting"] /\ gen' = gen \cup {p}
            /\ UNCHANGED <<roles,vote>>
Callback(p) == /\ p \in gen /\ Local(p)
               /\ \E next \in {"error","ready"} : upstream' = [upstream EXCEPT ![p] = next]
               /\ gen' = IF upstream'[p] = "error" THEN gen \ {p} ELSE gen
               /\ UNCHANGED <<roles,vote>>
Close(p) == /\ roles' = [roles EXCEPT ![p] = "closed"] /\ gen' = gen \ {p}
            /\ vote' = vote \ {p} /\ upstream' = [upstream EXCEPT ![p] = "idle"]
Next == \E p \in Processes : Elect(p) \/ Verify(p) \/ Lost(p) \/ Eager(p) \/ Start(p) \/ Callback(p) \/ Close(p)
Spec == Init /\ [][Next]_vars
OneEndpointOwner == Cardinality(Owners) <= 1
UpstreamLocal == \A p \in Processes : upstream[p] # "idle" => Local(p)
ClosedQuiet == \A p \in Processes : roles[p] = "closed" => p \notin gen \cup vote
=============================================================================
