---
description: >-
  Read it before you write or change an OpenAIModel, or when a call of it fails: the model's name, the key, the shapes
  that OpenAI accepts, another server than OpenAI's, and what a timeout covers.
---

# OpenAI's models

An agent or a prompt step uses it as `model = @gpt`.

```tess
Config
  port = %env(PORT, "8080")%
  openai_api_key = %secret(OPENAI_API_KEY)%
  model = %env(MODEL, "gpt-6-luna")%
// ...
OpenAIModel(gpt)
  Config
    apiKey = {{ config.openai_api_key }}
    model = {{ config.model }}
    effort = "low"
    timeout = 60_000
```

- **It calls the Responses API,** at `/responses` below `baseUrl`, which therefore ends in `/v1` for most servers. One that only has Chat Completions doesn't work, and neither does Azure OpenAI.
- `effort` also takes `none` and `minimal`. Which ones a model takes differs, and it refuses the others when it is called.
- **Give a `Result` and the `Params` of a tool no optional properties and no defaults.** With one of them anywhere, the schema is sent as not strict, and the model may then answer in another shape. Use `nullable = true`.
- A strict schema must be an object, so a `Result` can't be a list alone, and it takes no `uri`: write `string`, and say in the `description` that it is a URL.
- `organization` is an option, but a project is not: that is the variable `OPENAI_PROJECT_ID`. Without the options, `OPENAI_BASE_URL` and `OPENAI_ORG_ID` of the machine count too.
- The calls ask OpenAI to store nothing, so they can't be looked up there later.
- **`timeout` is the longest silence,** before the reply begins and within it, so a long reply that keeps coming isn't cut off. It is for one try: with `retryCount` at 2, a server that doesn't answer takes three of them. A reply that stalls is tried again too, unless a client that follows the run was already shown some of its text: then the call fails.
- No test shows that the name, the key and the options work, since a mock replaces the whole block. Ask for one real call after you change them.
