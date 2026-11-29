---- MODULE Counter_broken_1 ----
EXTENDS Naturals
VARIABLE x
Init == x = 0
Next == x' = x + 1
Spec == Init /\ [][Next]_x
INV_1 == x \in 0..3
====
