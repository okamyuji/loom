---- MODULE Counter ----
\* loom-design: docs/design/counter.md
\* loom-inv: INV-1
\* loom-code: src/counter.js src/counter.test.js
EXTENDS Naturals
VARIABLE x
Init == x = 0
Next == x' = (x + 1) % 4
Spec == Init /\ [][Next]_x
INV_1 == x \in 0..3
====
