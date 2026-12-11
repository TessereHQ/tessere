---
'@tessere/service': minor
---

**Breaking:** `@tessere/project` is now `@tessere/service`, and its type `Project` is `Service`, of kind `service`, whose `title` is now `name`. From TypeScript, `new Service({ name })` replaces `new Project({ title })`.
