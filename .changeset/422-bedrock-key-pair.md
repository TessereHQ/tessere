---
'@tessere/model-bedrock': patch
---

A `BedrockModel` signs its calls with the script's `accessKeyId` and `secretAccessKey` also when the machine has `AWS_BEARER_TOKEN_BEDROCK`, and a service that gives only one of the two is refused when it starts, rather than fail on every call.
