---
'@tessere/listener-filesystem': minor
---

**Breaking:** A file removed and written again, however soon, is now `deleted` and then `created`, so a watcher with `on = ["created"]` handles it, where a file written again within about 100 ms was one `changed`. An editor's save that moves the old file away first is now `deleted` and `created` too, rather than `changed`, a deletion is handled about 100 ms sooner, and an editor's temporary files, such as `orders.csv~`, are reported like any other file: leave them out with `ignore = ["**/*~"]`. Watching and `poll` now report the same changes.
