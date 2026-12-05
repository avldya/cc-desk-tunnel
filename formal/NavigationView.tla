----------------------------- MODULE NavigationView -----------------------------
EXTENDS Naturals, Sequences
CONSTANT Sessions
VARIABLES link,selected,page,pending,sent,ack,applied,delivery,trail,at,drawer,modal,host
H == INSTANCE ClientHistory WITH Parts <- 2, Window <- 1, Nil <- "none"
wire == <<link,selected,page,pending,sent,ack,applied,delivery>>
ui == <<trail,at,drawer,modal,host>>
vars == <<wire,ui>>
Route(p,s) == [screen |-> p, session |-> s]
Init == /\ H!Init /\ trail = <<Route("chat","none")>> /\ at = 1 /\ drawer = FALSE
        /\ modal = "none" /\ host \in {"desktop","browser"}
Apply(route) == IF route.session # "none" /\ link = "online" THEN H!Select(route.session) ELSE UNCHANGED wire
Visit(p,s) == /\ (host = "desktop" \/ p # "schedules") /\ s \in Sessions
              /\ LET route == Route(p,s) IN
                  /\ Apply(route)
                  /\ trail' = Append(IF at = 2 THEN <<trail[at]>> ELSE SubSeq(trail,1,at),route)
              /\ at' = Len(trail') /\ drawer' = FALSE /\ modal' = "none" /\ UNCHANGED host
Move(n) == /\ n \in 1..Len(trail) /\ n # at /\ at' = n /\ Apply(trail[n])
           /\ drawer' = FALSE /\ modal' = "none" /\ UNCHANGED <<trail,host>>
Overlay == /\ modal' \in {"none","search","export","settings","preview"}
           /\ drawer' \in BOOLEAN /\ UNCHANGED <<wire,trail,at,host>>
Wire == /\ (H!Open \/ H!Lose \/ H!Ack \/ H!SendPart \/ H!Apply \/ H!Cancel \/ H!Ready)
        /\ UNCHANGED ui
Next == Overlay \/ Wire \/ (\E n \in {1,2} : Move(n))
        \/ \E p \in {"chat","settings","schedules","help"}, s \in Sessions : Visit(p,s)
Spec == Init /\ [][Next]_vars
Bounds == at \in 1..Len(trail) /\ Len(trail) <= 2
HostCapability == host = "browser" => \A i \in 1..Len(trail) : trail[i].screen # "schedules"
Surface == H!WindowBound /\ H!PageIdentity
=============================================================================
