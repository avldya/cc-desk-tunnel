---------------------------- MODULE Lifecycle ----------------------------
EXTENDS Naturals
VARIABLES closing, bind, port, nextPort, check, notice, timer
vars == <<closing, bind, port, nextPort, check, notice, timer>>
Init == /\ closing = FALSE /\ bind = "first" /\ port = FALSE /\ nextPort = FALSE
        /\ check = "idle" /\ notice = FALSE /\ timer = TRUE
Bound ==
  /\ bind \in {"first","second"}
  /\ IF bind = "first"
     THEN /\ port' = TRUE /\ nextPort' = FALSE /\ bind' = IF closing THEN "done" ELSE "second"
     ELSE /\ nextPort' = TRUE /\ UNCHANGED port /\ bind' = "done"
  /\ UNCHANGED <<closing,check,notice,timer>>
BindFailed == /\ bind \in {"first","second"} /\ bind' = "done"
              /\ port' = FALSE /\ nextPort' = FALSE /\ UNCHANGED <<closing,check,notice,timer>>
StartCheck == /\ ~closing /\ timer /\ check = "idle" /\ check' = "pending"
              /\ UNCHANGED <<closing,bind,port,nextPort,notice,timer>>
Checked == /\ check = "pending" /\ check' = "idle" /\ notice' = ~closing
           /\ UNCHANGED <<closing,bind,port,nextPort,timer>>
Stop == /\ ~closing /\ closing' = TRUE /\ timer' = FALSE /\ notice' = FALSE
        /\ UNCHANGED <<bind,port,nextPort,check>>
Clean == /\ closing /\ bind = "done" /\ bind' = "released" /\ port' = FALSE /\ nextPort' = FALSE
         /\ UNCHANGED <<closing,check,notice,timer>>
Next == Bound \/ BindFailed \/ StartCheck \/ Checked \/ Stop \/ Clean \/ (closing /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Bound \/ BindFailed) /\ WF_vars(Clean) /\ WF_vars(Checked)
Released == bind = "released" => ~port /\ ~nextPort
StoppedQuiet == closing => ~notice /\ ~timer
EventuallyReleased == closing ~> (bind = "released" /\ check = "idle")
=============================================================================
