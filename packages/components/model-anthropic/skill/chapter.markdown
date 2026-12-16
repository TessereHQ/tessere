---
description: >-
  Read it before you write or change an AnthropicModel, or when a call of it fails: the model's name, the key, effort
  and maxTokens, a gateway, and what a timeout covers.
---

# Claude models, from Anthropic

An agent or a prompt step uses it as `model = @claude`.

```tess
Config
  port = %env(PORT, "8080")%
  anthropic_api_key = %secret(ANTHROPIC_API_KEY)%
  model = %env(MODEL, "claude-opus-5-5")%
// ...
AnthropicModel(claude)
  Config
    apiKey = {{ config.anthropic_api_key }}
    model = {{ config.model }}
    effort = "high"
    // The thinking counts too, and takes more of it at a higher effort.
    maxTokens = 32_000
    timeout = 60_000
```

- **`model` is the id of Anthropic's own API,** such as `claude-opus-5-5`, `claude-sonnet-5-5` or `claude-haiku-5-5`, without a date. Ids of Amazon Bedrock, such as `anthropic.claude-opus-5-5`, are others. A wrong one fails the first call, with a 404.
- **Without `effort`, the model chooses:** `medium` for `claude-opus-5-5` and `claude-haiku-5-5`, and `high` for the other current ones. `claude-haiku-4-5` refuses the option.
- There is no option for the temperature, for turning thinking off, for Anthropic's own tools, such as web search, or for another model when one refuses.
- **The API refuses schemas that are too complex,** with a 400: more than 24 optional properties in a `Result`, 16 nullable ones in that and the tools together, or 20 tools that have no optional parameter.
- **`baseUrl` goes without `/v1`,** which is added. Without `baseUrl`, the variable `ANTHROPIC_BASE_URL` of the machine decides where the calls go, with the key. The key is sent as a bearer token, not as `x-api-key`, which a gateway may ask for.
- **`timeout` is the longest silence,** before the reply begins and within it, so a long reply that keeps coming isn't cut off. It is for one try: with `retryCount` at 2, a server that doesn't answer takes three of them. A reply that stalls is tried again too, unless a client that follows the run was already shown some of its text: then the call fails.
- No test shows that the name, the key and the options work, since a mock replaces the whole block. Ask for one real call after you change them.
