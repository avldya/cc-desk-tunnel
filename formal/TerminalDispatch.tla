---------------------------- MODULE TerminalDispatch ----------------------------
\* One PTY serves manual (desktop/tell/ACP), scheduled and idle-compaction writes.
\* Between accepting the request and the first write another writer may have used it.
EXTENDS Naturals
CONSTANT Recheck
VARIABLES id,live,owner,activity,typing,delivered,wrongEnter,staleOpen,
          screen,request,expected,cache,invalidWrite,maintenance
T == INSTANCE TerminalCommands WITH Peers <- {"desktop","cli"}, RecheckBeforeEnter <- TRUE
pty == <<id,live,owner,activity,typing,delivered,wrongEnter,staleOpen>>
local == <<screen,request,expected,cache,invalidWrite,maintenance>>
vars == <<pty,local>>
Init == /\ T!Init /\ screen="empty" /\ request="none" /\ expected=0
        /\ cache="due" /\ invalidWrite=FALSE /\ maintenance=FALSE
Surface == /\ screen' \in {"empty","draft","menu"} /\ UNCHANGED <<pty,request,expected,cache,invalidWrite,maintenance>>
Timer == /\ cache' \in {"due","cancelled","expired"}
         /\ request'=IF request="compact" THEN "obsolete" ELSE request
         /\ UNCHANGED <<pty,screen,expected,invalidWrite,maintenance>>
Admin == /\ maintenance'=~maintenance /\ UNCHANGED <<pty,screen,request,expected,invalidWrite,cache>>
Eligible(r) == r#"obsolete" /\ live /\ screen="empty" /\ maintenance=FALSE /\ activity#"waiting"
               /\ (r="compact" => cache="due" /\ activity="idle")
Queue(r) == /\ request="none" /\ Eligible(r) /\ (r="schedule" => activity="idle")
            /\ request'=r /\ expected'=id /\ UNCHANGED <<pty,screen,cache,maintenance,invalidWrite>>
Write == /\ request#"none" /\ expected=id /\ T!Type(expected)
         /\ (~Recheck \/ Eligible(request))
         /\ invalidWrite'=(invalidWrite \/ ~Eligible(request))
         /\ request'="none" /\ UNCHANGED <<expected,screen,cache,maintenance>>
Discard == /\ request#"none" /\ (expected#id \/ ~Eligible(request))
           /\ request'="none" /\ UNCHANGED <<pty,expected,screen,cache,maintenance,invalidWrite>>
Finish == /\ T!Finish /\ screen#"menu" /\ maintenance=FALSE /\ UNCHANGED local
RejectEnter == /\ (maintenance \/ screen="menu") /\ typing#0 /\ typing'=0 /\ delivered'=FALSE
               /\ UNCHANGED <<id,live,owner,activity,wrongEnter,staleOpen,local>>
Life == /\ ((\E p \in {"desktop","cli"}, e \in 0..2 : T!Open(p,e))
            \/ T!Close(id) \/ (\E a \in {"idle","working","waiting"} : T!Report(a)))
        /\ UNCHANGED local
Next == Life \/ Admin \/ Timer \/ Surface \/ Write \/ Discard \/ Finish \/ RejectEnter
        \/ \E r \in {"manual","schedule","compact"} : Queue(r)
Spec == Init /\ [][Next]_vars
LiveScreenAtWrite == ~invalidWrite
EnterAtPromptOnly == T!EnterAtPromptOnly
OldIdCannotReopen == T!OldIdCannotReopen
NoMenuEnter == [][(typing#0 /\ typing'=0 /\ delivered') => screen#"menu" /\ ~maintenance]_vars
=============================================================================
