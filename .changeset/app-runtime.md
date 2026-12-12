---
'@tessere/runtime': minor
---

`Runtime.invoke` runs a script whose root is a command-line app once, for one command line, and gives its exit code, and `Runtime.rootType` says whether a distribution's scripts are services or apps. A distribution's `command` is named after its package's bin, and a service definition's `%env(NAME, "default")%` gives a default for a variable that isn't set.
