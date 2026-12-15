---
'@tessere/dsl': patch
---

An attribute or a field that takes a text or a list, such as the `brokers` of a `KafkaConnector`, is now described as both in the editor's hover, in the attribute tables of `tessere export components --type`, and in the tables of a connector's request and response, with each limit beside the type it limits: `string, at least 1 characters, or a list of (string, at least 1 characters), at least 1`, rather than `a list of string, at least 1 characters, at least 1 characters, at least 1`.
