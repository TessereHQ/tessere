# @tessere/model-anthropic

Claude models, through the Anthropic API, for Tessere's agents and prompt steps.

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```text
AnthropicModel(claude)
  Config
    apiKey = {{ config.anthropic_api_key }}
    model = "claude-opus-5-5"
    effort = "medium"
```

| Setting            | Default   | Meaning                                                                                             |
| ------------------ | --------- | --------------------------------------------------------------------------------------------------- |
| `apiKey`           |           | The API key, from the service's `Config`, such as `%secret(ANTHROPIC_API_KEY)%`                     |
| `model`            |           | The model's id, such as `claude-opus-5-5`, `claude-sonnet-5-5` or `claude-haiku-5-5`                |
| `effort`           |           | How much the model thinks before it answers: `low`, `medium`, `high`, `xhigh` or `max`              |
| `maxTokens`        | `16_000`  | The most tokens one reply may have                                                                  |
| `timeout`          | `120_000` | The longest silence, in milliseconds, before the reply begins or within it, after which a try fails |
| `retryCount`       | `2`       | How many times a call that fails for a passing reason, such as a rate limit, is tried again         |
| `baseUrl`          |           | Another address for the API, such as a gateway                                                      |
| `structuredOutput` | `true`    | Whether the final answer is asked for as structured output                                          |

Each call is reported as `call.completed` (debug), with the tokens it used, or `call.failed` (warn).

## License

[Apache-2.0](LICENSE)
