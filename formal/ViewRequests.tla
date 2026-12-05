----------------------------- MODULE ViewRequests -----------------------------
EXTENDS Naturals, FiniteSets, Sequences
CONSTANT Fixed
Ids == {"a","b","c"}
K == {"page","action"}
VARIABLES running, cache, order, pending, replies, busy, latest, shown, stale, mode
C == INSTANCE RequestCache WITH Ids <- Ids, Inputs <- K, Limit <- 2, Nil <- "none"
server == <<running,cache,order>>
ui == <<pending,replies,busy,latest,shown,stale,mode>>
vars == <<server,ui>>
Init == /\ C!Init /\ mode \in K /\ pending={} /\ replies={} /\ busy=FALSE /\ latest="none" /\ shown="none" /\ stale=FALSE
Start(i,k) == /\ k=mode /\ i \notin pending /\ C!Start(i,k)
              /\ pending' = pending \cup {i} /\ busy'=TRUE /\ latest' = IF k="page" THEN i ELSE latest
              /\ UNCHANGED <<replies,shown,stale,mode>>
Complete(i) == /\ C!Finish(i) /\ replies'=replies \cup {i} /\ UNCHANGED <<pending,busy,latest,shown,stale,mode>>
Receive(i) == /\ i \in replies /\ pending'=pending \ {i} /\ replies'=replies \ {i}
              /\ busy'=(IF Fixed THEN IF mode="action" THEN pending' # {} ELSE latest \in pending' ELSE FALSE)
              /\ shown' = IF mode="page" /\ (~Fixed \/ i=latest) THEN i ELSE shown
              /\ stale' = (stale \/ (mode="page" /\ i # latest /\ ~Fixed))
              /\ UNCHANGED <<server,latest,mode>>
Next == (\E i \in Ids : Complete(i) \/ Receive(i) \/ \E k \in K : Start(i,k)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
BusyUntilAnswered == busy <=> (IF mode="action" THEN pending # {} ELSE latest \in pending)
LatestResponse == ~stale
Owned == C!Pending \subseteq pending /\ replies \subseteq pending /\ C!Bounded
=============================================================================
