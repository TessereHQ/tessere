---
'@tessere/dsl': patch
---

An attribute that takes a text or a list, such as the `brokers` of a `KafkaConnector`, is now described as both in the editor's hover and in the attribute tables of `tessere export components --type`: `string, at least 1 characters, or a list of (string, at least 1 characters), at least 1`, rather than `a list of string, at least 1 characters, at least 1 characters, at least 1`. Those descriptions, and the tables of a connector's request and response, now give each limit beside the type it limits.
