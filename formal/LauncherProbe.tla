---------------------------- MODULE LauncherProbe ----------------------------
EXTENDS Naturals
CONSTANT Fixed
VARIABLES phase,pointed,verified,attempts,boot,healthy,form,probe,signing,validProbe,validSign,opened
R == INSTANCE Release
ui == <<form,probe,signing,validProbe,validSign,opened>>
vars == <<<<phase,pointed,verified,attempts,boot,healthy>>,ui>>
Init == /\ R!Init /\ form = "A" /\ probe = "-" /\ signing = "-" /\ validProbe = FALSE
        /\ validSign = FALSE /\ opened = "-"
Edit(s) == /\ opened = "-" /\ form' = s /\ validProbe' = FALSE /\ validSign' = FALSE
           /\ UNCHANGED <<<<phase,pointed,verified,attempts,boot,healthy>>,probe,signing,opened>>
Probe == /\ probe = "-" /\ opened = "-" /\ probe' = form /\ validProbe' = TRUE
         /\ UNCHANGED <<<<phase,pointed,verified,attempts,boot,healthy>>,form,signing,validSign,opened>>
Answer == /\ probe # "-" /\ probe' = "-" /\ validProbe' = FALSE
          /\ IF healthy /\ (validProbe \/ ~Fixed) /\ opened = "-" THEN /\ signing' = probe /\ validSign' = validProbe
             ELSE UNCHANGED <<signing,validSign>>
          /\ UNCHANGED <<<<phase,pointed,verified,attempts,boot,healthy>>,form,opened>>
Open == /\ signing # "-" /\ signing' = "-" /\ opened' = IF validSign \/ ~Fixed THEN signing ELSE opened
        /\ UNCHANGED <<<<phase,pointed,verified,attempts,boot,healthy>>,form,probe,validProbe,validSign>>
Cancel == /\ signing' = "-" /\ validSign' = FALSE /\ validProbe' = FALSE /\ opened' = "-"
          /\ UNCHANGED <<<<phase,pointed,verified,attempts,boot,healthy>>,probe,form>>
Next == Probe \/ Answer \/ Open \/ Cancel \/ (\E s \in {"A","B"} : Edit(s)) \/ (R!Next /\ UNCHANGED ui)
Spec == Init /\ [][Next]_vars
CurrentService == opened = "-" \/ opened = form
=============================================================================
