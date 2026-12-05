------------------------------ MODULE SourceFlow ------------------------------
EXTENDS Naturals, Sequences
CONSTANTS Roots, Edges, Deferred, Resumes
VARIABLE pc
vars == <<pc>>
Init == pc \in Roots
Next == pc' \in Edges[pc]
Spec == Init /\ [][Next]_vars
Defined == pc \in 1..Len(Edges) /\ Edges[pc] # {}
\* A suspended JS activation is resumed by its continuation, which has a
\* normal and an exceptional exit. It cannot skip straight to a later write.
Suspension == [][(pc \in Deferred) => pc' \in Resumes]_vars
=============================================================================
