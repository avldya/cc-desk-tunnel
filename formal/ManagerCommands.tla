--------------------------- MODULE ManagerCommands ---------------------------
EXTENDS FiniteSets
CONSTANT Fixed
Ops == {"help","setup","init","build","pull","up","status","logs","stop","restart",
  "upgrade","summary","client","token","release-token","uninstall","connection",
  "backup","restore","certificate","renew"}
Reads == {"help","status","logs","summary","connection"}
VARIABLES initialized,service,image,published,backup,op,step,prior,oldImage,wrong
vars == <<initialized,service,image,published,backup,op,step,prior,oldImage,wrong>>
Init == /\ initialized = FALSE /\ service = "absent" /\ image = "old" /\ published = FALSE
        /\ backup = FALSE /\ op = "-" /\ step = "idle" /\ prior = "absent" /\ oldImage = "old" /\ wrong = FALSE
Begin(c) == /\ step = "idle"
            /\ (initialized \/ c \in {"help","setup","init"})
            /\ (c = "init" => ~initialized) /\ (c = "restore" => backup)
            /\ op' = c /\ step' = "preflight" /\ prior' = service /\ oldImage' = image
            /\ UNCHANGED <<initialized,service,image,published,backup,wrong>>
Finish == /\ op' = "-" /\ step' = "idle"
Simple == /\ step = "preflight" /\ op \in Reads \cup {"init","stop","uninstall","client","build","pull"}
          /\ initialized' = (initialized \/ op = "init")
          /\ published' = (published \/ op = "client")
          /\ service' = CASE op = "uninstall" -> "absent"
                            [] op = "stop" /\ service = "up" -> "down" [] OTHER -> service
          /\ image' = IF op \in {"build","pull"} THEN "candidate" ELSE image
          /\ Finish /\ UNCHANGED <<prior,oldImage,wrong,backup>>
Stage == /\ step = "preflight" /\ op \notin Reads \cup {"init","stop","uninstall","client","build","pull"}
         /\ step' = "prepared" /\ initialized' = (initialized \/ op = "setup")
         /\ image' = IF op = "upgrade" THEN "candidate" ELSE image
         /\ service' = IF op \in {"backup","restore","certificate","renew"} /\ service = "up" THEN "down" ELSE service
         /\ UNCHANGED <<op,oldImage,prior,wrong,published,backup>>
Activate == /\ step = "prepared" /\ step' = "checking"
            /\ service' = CASE op \in {"setup","up","upgrade","restore"} -> "up"
                           [] OTHER -> prior
            /\ UNCHANGED <<initialized,op,oldImage,prior,image,wrong,backup,published>>
Success == /\ step = "checking" /\ Finish /\ backup' = (backup \/ op \in {"backup","restore"})
           /\ UNCHANGED <<initialized,service,image,prior,oldImage,published,wrong>>
Fail == /\ step \in {"preflight","prepared","checking"} /\ Finish
        /\ image' = IF Fixed \/ op # "upgrade" THEN oldImage ELSE image
        /\ service' = IF Fixed \/ op # "upgrade" THEN prior ELSE service
        /\ wrong' = (wrong \/ (op = "upgrade" /\ (image' # oldImage \/ service' # prior)))
        /\ UNCHANGED <<initialized,prior,oldImage,published,backup>>
Next == Simple \/ Stage \/ Activate \/ Success \/ Fail \/ \E c \in Ops : Begin(c)
Spec == Init /\ [][Next]_vars
CanServe == service = "up" => initialized
Rollback == ~wrong
=============================================================================
