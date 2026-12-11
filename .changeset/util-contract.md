---
'@tessere/core': minor
---

An expression engine can take helpers that a distribution mounts on it, which its expressions find on `util`: `IExpressionEngine` gains the optional `withUtil` and `util`, and `mountUtil`, `readUtil` and `standInUtil` mount helpers, check what an expression reads of them, and give stand-ins for tools that check expressions without running them.
