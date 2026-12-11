---
'@tessere/expression-coffeescript': minor
---

**Breaking:** the CoffeeScript engine runs on the distribution's JavaScript engine, which it is given as its argument, `args: ['@JavaScriptExpressions']` in `services.yaml`, and shares its helpers on `util`. `tessere-distro update` writes the argument when it adds the engine; a distribution that wires CoffeeScript itself adds it. It can still be the default engine.
