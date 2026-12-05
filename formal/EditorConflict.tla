---------------------------- MODULE EditorConflict ----------------------------
CONSTANT Fixed
VARIABLES saved,seen,pending,result,draft,base,read,edited,lost
I == INSTANCE Instructions WITH Editors <- {"window","other"}, Contents <- {"A","B"}, Empty <- ""
ui == <<draft,base,read,edited,lost>>
vars == <<<<saved,seen,pending,result>>,ui>>
Init == /\ I!Init /\ draft = "" /\ base = "" /\ read = "none" /\ edited = FALSE /\ lost = FALSE
Read == /\ read = "none" /\ read' = saved /\ edited' = FALSE
        /\ UNCHANGED <<draft,base,lost,saved,seen,pending,result>>
Type(v) == /\ draft' = v /\ edited' = TRUE /\ UNCHANGED <<<<saved,seen,pending,result>>,base,read,lost>>
Arrive == /\ read # "none" /\ read' = "none"
          /\ draft' = IF Fixed /\ edited THEN draft ELSE read
          /\ base' = IF Fixed /\ edited THEN base ELSE read
          /\ lost' = (lost \/ (edited /\ draft' # draft))
          /\ seen' = [seen EXCEPT !["window"] = base']
          /\ pending' = pending \cup {"window"} /\ result' = "read"
          /\ UNCHANGED <<saved,edited>>
External == /\ (I!Read("other") \/ \E v \in {"A","B"} : I!Save("other",v)) /\ UNCHANGED ui
Save == /\ read = "none" /\ "window" \in pending
        /\ I!Save("window",draft) /\ base = seen["window"]
        /\ base' = IF result' = "written" THEN draft ELSE base
        /\ UNCHANGED <<draft,edited,lost,read>>
Next == Read \/ Arrive \/ Save \/ External \/ \E v \in {"A","B",""} : Type(v)
Spec == Init /\ [][Next]_vars
Preserved == ~lost
VersionCheck == I!NoLostUpdate
=============================================================================
