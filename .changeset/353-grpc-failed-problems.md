---
'@tessere/listener-grpc': patch
---

When a responder of the listener that replaces one of its own answers fails itself, `request.failed` no longer carries the `problems` or the `error` of the answer it was replacing, such as parameters a workflow rejected or a message that can't be read, only why the responder failed.
