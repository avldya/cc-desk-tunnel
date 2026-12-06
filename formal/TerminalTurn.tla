---------------------------- MODULE TerminalTurn ----------------------------
EXTENDS Naturals
\* One observed work -> idle transition and an optional next working hook in the
\* same batch. The transcript can arrive before idle, during the wait or too late.
VARIABLES phase, journal, waited, nextWork, visible, notice, early, follower
vars == <<phase,journal,waited,nextWork,visible,notice,early,follower>>
Init == /\ phase="working" /\ journal="absent" /\ waited=0 /\ nextWork=FALSE
        /\ visible="away" /\ notice="none" /\ early=FALSE /\ follower="following"
Screen == /\ visible' \in {"away","front","muted"} /\ UNCHANGED <<phase,journal,waited,nextWork,notice,early,follower>>
Journal == /\ journal="absent" /\ journal'="written" /\ UNCHANGED <<phase,waited,nextWork,visible,notice,early,follower>>
Import == /\ journal="written" /\ journal'="read" /\ UNCHANGED <<phase,waited,nextWork,visible,notice,early,follower>>
WaitChoice == /\ phase="working" /\ phase'="waiting" /\ follower'="awaiting_terminal"
              /\ notice'=IF visible="away" THEN "waiting" ELSE "none"
              /\ UNCHANGED <<journal,waited,nextWork,visible,early>>
Answer == /\ phase="waiting" /\ phase'="working" /\ follower'="following"
          /\ UNCHANGED <<journal,waited,nextWork,visible,notice,early>>
IdleHook == /\ phase="working" /\ phase'="reading" /\ nextWork' \in BOOLEAN
            /\ UNCHANGED <<journal,waited,visible,notice,early,follower>>
Tick == /\ phase="reading" /\ waited<2 /\ waited'=waited+1
        /\ UNCHANGED <<phase,journal,nextWork,visible,notice,early,follower>>
Publish == /\ phase="reading" /\ (journal="read" \/ waited=2)
           /\ phase'="published" /\ follower'="done"
           /\ notice'=IF visible="away" THEN "done" ELSE "none"
           /\ early'=(journal#"read" /\ waited<2)
           /\ UNCHANGED <<journal,waited,nextWork,visible>>
NextTurn == /\ phase="published" /\ nextWork /\ phase'="working" /\ journal'="absent"
            /\ waited'=0 /\ nextWork'=FALSE /\ notice'="none" /\ follower'="following" /\ UNCHANGED <<visible,early>>
Next == Screen \/ Journal \/ Import \/ WaitChoice \/ Answer \/ IdleHook \/ Tick \/ Publish \/ NextTurn
Spec == Init /\ [][Next]_vars
ContentOrTimeout == ~early
NoSpuriousCompletion == follower="done" => phase="published"
Quiet == [][(notice' # notice /\ notice' # "none") => visible="away"]_vars
=============================================================================
