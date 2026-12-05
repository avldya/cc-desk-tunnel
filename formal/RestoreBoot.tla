------------------------------ MODULE RestoreBoot ------------------------------
EXTENDS Naturals, FiniteSets
CONSTANT FixedBoot
VARIABLES phase,pointed,verified,attempts,boot,healthy,journal,oldLive,newLive,oldDir,newDir,serving,wasUp,safety
R == INSTANCE Release
T == INSTANCE RestoreTransaction WITH Entries <- {"config","state"}, Fixed <- TRUE, phase <- journal
vars == <<<<phase,pointed,verified,attempts,boot,healthy>>,<<journal,oldLive,newLive,oldDir,newDir,serving,wasUp,safety>>>>
Init == R!Init /\ T!Init
Maintenance == /\ T!Next /\ UNCHANGED <<phase,pointed,verified,attempts,boot,healthy>>
Start == /\ R!Boot /\ (IF FixedBoot THEN journal \notin {"saving","installing","undoOld","undoNew"} ELSE TRUE)
         /\ serving' = TRUE /\ UNCHANGED <<journal,oldLive,newLive,oldDir,newDir,wasUp,safety>>
Runtime == /\ (R!Listen \/ R!Check \/ R!Found \/ R!Install \/ R!Downloaded \/ R!Failure \/ R!Publish)
           /\ serving /\ UNCHANGED <<journal,oldLive,newLive,oldDir,newDir,serving,wasUp,safety>>
Next == Maintenance \/ Start \/ Runtime
Spec == Init /\ [][Next]_vars
Consistent == T!WholeData /\ T!OriginalRecoverable /\ R!OnlyVerified
=============================================================================
