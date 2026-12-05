------------------------------ MODULE ImageBuild ------------------------------
CONSTANT WebInheritsServerModules
VARIABLES source, server, web, webModules, overlayFailure, image
vars == <<source, server, web, webModules, overlayFailure, image>>
\* A checkout builds the renderer; a server archive carries a verified Web tree.
Init == /\ source \in {"checkout","archive"} /\ server = "new" /\ web = "new"
        /\ webModules = "none" /\ overlayFailure = FALSE /\ image = "absent"
ServerInstall == /\ server = "new" /\ server' = "installed"
                 /\ UNCHANGED <<source,web,webModules,overlayFailure,image>>
StartWeb == /\ web = "new" /\ (~WebInheritsServerModules \/ server = "installed")
            /\ webModules' = IF WebInheritsServerModules THEN "server" ELSE "none"
            /\ web' = IF source = "archive" THEN "ready" ELSE "installing"
            /\ UNCHANGED <<source,server,overlayFailure,image>>
WebInstall == /\ web = "installing"
              /\ IF webModules = "server"
                    THEN \E ioError \in BOOLEAN :
                          /\ overlayFailure' = ioError
                          /\ web' = IF ioError THEN "failed" ELSE "built"
                          /\ webModules' = IF ioError THEN webModules ELSE "renderer"
                    ELSE /\ web' = "built" /\ webModules' = "renderer" /\ UNCHANGED overlayFailure
              /\ UNCHANGED <<source,server,image>>
WebReady == /\ web = "built" /\ web' = "ready" /\ UNCHANGED <<source,server,webModules,overlayFailure,image>>
Assemble == /\ server = "installed" /\ web = "ready" /\ image = "absent" /\ image' = "ready"
            /\ UNCHANGED <<source,server,web,webModules,overlayFailure>>
Next == ServerInstall \/ StartWeb \/ WebInstall \/ WebReady \/ Assemble \/ ((image = "ready" \/ web = "failed") /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
NoCrossStageCleanupFailure == ~overlayFailure
CompleteImage == image = "ready" => server = "installed" /\ web = "ready"
=============================================================================
