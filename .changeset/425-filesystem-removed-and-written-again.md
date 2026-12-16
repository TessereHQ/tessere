---
'@tessere/listener-filesystem': minor
---

**Breaking:** A deletion is no longer held back for 100 ms and joined with a creation of the same file in that time into one `changed`: it is handled as soon as the listener sees it, so a file removed and written again is `deleted` and then `created` once the listener has seen it go, and a watcher with `on = ["created"]` handles it. A file replaced faster than that may still be one `changed`, so a watcher that must not miss a replaced file takes `changed` too. An editor's temporary files, such as `orders.csv~`, are now reported like any other file: leave them out with `ignore = ["**/*~"]`.
