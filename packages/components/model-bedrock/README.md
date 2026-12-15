# @tessere/model-bedrock

Models on Amazon Bedrock, such as Claude, Amazon Nova or Llama, through the Converse API, for Tessere's agents and prompt steps.

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```text
BedrockModel(claude)
  Config
    region = "us-east-1"
    model = "anthropic.claude-opus-5-5"
    effort = "medium"
```

Without `apiKey` or `accessKeyId`, the calls are signed with the default AWS credentials: the environment, a shared profile, or the role of the instance, task or function the service runs as. A key pair the script gives goes before `AWS_BEARER_TOKEN_BEDROCK` in the environment, and with half a pair the service doesn't start.

| Setting            | Default   | Meaning                                                                                                          |
| ------------------ | --------- | ---------------------------------------------------------------------------------------------------------------- |
| `region`           |           | The AWS region, such as `us-east-1`                                                                              |
| `model`            |           | The model's id, an inference profile's id, or an ARN, such as `anthropic.claude-opus-5-5`                        |
| `apiKey`           |           | A Bedrock API key, from the service's `Config`, such as `%secret(BEDROCK_API_KEY)%`                              |
| `accessKeyId`      |           | With `secretAccessKey`, and for temporary credentials `sessionToken`, the credentials that sign the calls        |
| `effort`           |           | How much the model thinks before it answers, for models that support it: `low`, `medium`, `high`, `xhigh`, `max` |
| `maxTokens`        | `16_000`  | The most tokens one reply may have                                                                               |
| `timeout`          | `120_000` | Milliseconds one call may wait for the API                                                                       |
| `retryCount`       | `2`       | How many times a call that fails for a passing reason, such as a rate limit, is tried again                      |
| `baseUrl`          |           | Another address for the API, such as a VPC endpoint                                                              |
| `structuredOutput` | `true`    | Whether the final answer is asked for as structured output                                                       |
| `promptCaching`    | `true`    | Whether the instructions and the conversation are marked for caching                                             |

Turn `structuredOutput` or `promptCaching` off for a model that does not support it. Each call is reported as `call.completed` (debug), with the tokens it used, or `call.failed` (warn).

## License

[Apache-2.0](LICENSE)
