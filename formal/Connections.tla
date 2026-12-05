---------------------------- MODULE Connections ----------------------------
EXTENDS FiniteSets
CONSTANTS Peers, Devices, Nil
VARIABLES stage, device, seats, away, jobs, owner, rendering, screen
vars == <<stage, device, seats, away, jobs, owner, rendering, screen>>
Blank == [p \in Peers |-> Nil]
Init == /\ stage = [p \in Peers |-> "closed"] /\ device = Blank
        /\ seats = [d \in Devices |-> {}] /\ away = {} /\ jobs = {}
        /\ owner = Nil /\ rendering = {} /\ screen = Nil
Step(p, old, new) ==
  /\ stage[p] = old /\ stage' = [stage EXCEPT ![p] = new]
  /\ UNCHANGED <<device, seats, away, jobs, owner, rendering, screen>>
Identify(p,d) ==
  /\ stage[p] = "desktop" /\ device[p] = Nil
  /\ device' = [device EXCEPT ![p] = d] /\ seats' = [seats EXCEPT ![d] = @ \cup {p}]
  /\ away' = away \ {d} /\ UNCHANGED <<stage, jobs, owner, rendering, screen>>
Disconnect(p,leave) ==
  LET d == device[p] IN
  /\ stage[p] # "closed" /\ stage' = [stage EXCEPT ![p] = "closed"]
  /\ seats' = [i \in Devices |-> seats[i] \ {p}]
  /\ device' = [device EXCEPT ![p] = Nil]
  /\ IF d \in Devices /\ seats'[d] = {} /\ d \in jobs
        THEN IF leave THEN /\ jobs' = jobs \ {d} /\ away' = away \ {d}
                      ELSE /\ jobs' = jobs /\ away' = away \cup {d}
        ELSE UNCHANGED <<jobs, away>>
  /\ owner' = IF owner = p THEN Nil ELSE owner
  /\ screen' = IF screen = p THEN Nil ELSE screen
  /\ rendering' = rendering \ {p}
Job(d) == /\ seats[d] # {} /\ jobs' = jobs \cup {d}
          /\ UNCHANGED <<stage, device, seats, away, owner, rendering, screen>>
Expire(d) == /\ d \in away /\ away' = away \ {d} /\ jobs' = jobs \ {d}
             /\ UNCHANGED <<stage, device, seats, owner, rendering, screen>>
\* One representative live PTY. A render token denotes a particular attachment;
\* replacement invalidates previous callbacks even on a second open by the same peer.
Attach(p) == /\ stage[p] = "desktop" /\ device[p] # Nil
             /\ owner' = p /\ rendering' = {p} /\ screen' = Nil
             /\ UNCHANGED <<stage, device, seats, away, jobs>>
Paint(p) == /\ p \in rendering /\ screen' = p /\ rendering' = {}
            /\ UNCHANGED <<stage, device, seats, away, jobs, owner>>
Detach == /\ owner # Nil /\ owner' = Nil /\ rendering' = {} /\ screen' = Nil
          /\ UNCHANGED <<stage, device, seats, away, jobs>>
Next == Detach \/ (\E d \in Devices : Job(d) \/ Expire(d))
        \/ \E p \in Peers :
            Step(p,"closed","first") \/ Step(p,"first","desktop") \/ Step(p,"first","browser")
            \/ Step(p,"first","carrier") \/ Step(p,"first","files")
            \/ Disconnect(p,TRUE) \/ Disconnect(p,FALSE) \/ Attach(p) \/ Paint(p)
            \/ \E d \in Devices : Identify(p,d)
Spec == Init /\ [][Next]_vars
OneSeat == \A p \in Peers, d \in Devices :
             (p \in seats[d]) <=> (device[p] = d /\ stage[p] = "desktop")
Grace == \A d \in away : seats[d] = {} /\ d \in jobs
OwnerOnly == /\ (owner # Nil => stage[owner] = "desktop")
             /\ (screen # Nil => screen = owner) /\ rendering \subseteq {owner}
=============================================================================
