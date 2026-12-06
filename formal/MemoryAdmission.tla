---------------------------- MODULE MemoryAdmission ----------------------------
EXTENDS Naturals, FiniteSets
VARIABLES run, terminal, mutation, account, upgrade, host, group, client, lowStart
A == INSTANCE Admission WITH Sessions <- {"a","b"}, Capacity <- 2
work == <<run,terminal,mutation,account,upgrade>>
vars == <<work,host,group,client,lowStart>>
\* A missing host reading denotes platforms on which the additional check is skipped.
Readings == {"low","enough","unknown"}
Free == host="unknown" \/ (host#"low" /\ group#"low")
Init == /\ A!Init /\ host \in Readings /\ group \in Readings /\ lowStart=FALSE /\ client="standby"
Sample == /\ host' \in Readings /\ group' \in Readings /\ UNCHANGED <<work,client,lowStart>>
Step == /\ A!Next
        /\ LET grows == ~(A!Live(run') \subseteq A!Live(run)) \/ ~(A!Live(terminal') \subseteq A!Live(terminal))
           IN /\ (grows => Free)
              /\ lowStart'= (lowStart \/ (grows /\ ~Free))
        /\ client'=IF client="attached" /\ terminal'["a"]=A!None THEN "standby" ELSE client
        /\ UNCHANGED <<host,group>>
Request == /\ client="standby" /\ client'="opening" /\ UNCHANGED <<work,host,group,lowStart>>
Open == /\ client="opening" /\ Free /\ A!Open("a") /\ client'="attached"
        /\ UNCHANGED <<host,group,lowStart>>
Refuse == /\ client="opening" /\ (~Free \/ ~A!Room \/ ~A!Admit \/ ~A!Free("a") \/ A!Live(mutation)#{})
          /\ client'="standby" /\ UNCHANGED <<work,host,group,lowStart>>
\* If Linux elects a disposable CLI on OOM, only that child exits. Kernel victim selection is external.
ChildExit(s) == /\ (run[s]#A!None \/ terminal[s]#A!None)
                /\ run'=[run EXCEPT ![s]=A!None] /\ terminal'=[terminal EXCEPT ![s]=A!None]
                /\ client'=IF s="a" /\ client="attached" THEN "standby" ELSE client
                /\ UNCHANGED <<mutation,account,upgrade,host,group,lowStart>>
Next == Sample \/ Step \/ Request \/ Open \/ Refuse \/ \E s \in {"a","b"} : ChildExit(s)
Spec == Init /\ [][Next]_vars
Safe == ~lowStart /\ A!WithinCapacity /\ A!Exclusive /\ A!AccountAlone
Attached == client="attached" => terminal["a"]#A!None
=============================================================================
