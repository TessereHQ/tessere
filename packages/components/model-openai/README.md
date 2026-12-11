# @tessere/model-openai

OpenAI models, through the OpenAI Responses API, for Tessere's agents and prompt steps.

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```text
OpenAIModel(gpt)
  Config
    apiKey = {{ config.openai_api_key }}
    model = {{ config.openai_model }}
```

| Setting            | Default   | Meaning                                                                                                  |
| ------------------ | --------- | -------------------------------------------------------------------------------------------------------- |
| `apiKey`           |           | The API key, from the service's `Config`, such as `%secret(OPENAI_API_KEY)%`                             |
| `model`            |           | The model's id at OpenAI                                                                                 |
| `organization`     |           | The organization the calls are billed to                                                                 |
| `effort`           |           | How much the model reasons before it answers: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` |
| `maxTokens`        | `16_000`  | The most tokens one reply may have                                                                       |
| `timeout`          | `120_000` | Milliseconds one call may take                                                                           |
| `retryCount`       | `2`       | How many times a call that fails for a passing reason is tried again                                     |
| `baseUrl`          |           | Another address for the API, such as a gateway                                                           |
| `structuredOutput` | `true`    | Whether the final answer is asked for as structured output                                               |

Each call is reported as `call.completed` (debug), with the tokens it used, or `call.failed` (warn). Nothing is stored at OpenAI: the conversation stays with Tessere, and is sent on every turn.

## License

[Apache-2.0](LICENSE)
