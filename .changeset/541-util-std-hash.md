---
'@tessere/core': minor
'@tessere/distro': minor
'@tessere/expression-javascript': patch
---

Expressions can hash text and sign it with Tessere's own helpers, in every distribution and every engine: `util.std.hash.sha256(text)`, and `sha512`, `sha1` and `md5`, gives the digest of the text's UTF-8 bytes, and `util.std.hmac.sha256(key, text)`, and `sha512`, its HMAC with a key, such as a signature an API asks for. Both give lower-case hex, or Base64 with `"base64"` or `"base64url"` as their last argument. An HMAC's key is text, or bytes written in hex or Base64 when its last argument is `{ key: "hex" }`, `{ key: "base64" }` or `{ key: "base64url" }`, with `encoding` beside it, for a secret given in Base64, or a key that is another HMAC, as AWS SigV4 chains them: `util.std.hmac.sha256(util.std.hmac.sha256(k, a), b, { key: "hex" })`. A key or text that isn't a string, a key that isn't valid in its encoding, or another encoding or option, fails the expression with a clear error. `sha1` and `md5` are for systems that ask for them, not for security. `tessere validate`, `tessere export components` and the agent skill know them, with a description of each.
