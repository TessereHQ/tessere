---
description: >-
  Read it before you write or change a BedrockModel, or when a call of it fails: how it signs in to AWS, inference
  profiles, the options that a model may refuse, and the limits of its schemas.
---

# Models on Amazon Bedrock

An agent or a prompt step uses it as `model = @claude`.

```tess
Config
  port = %env(PORT, "8080")%
  region = %env(AWS_REGION, "eu-west-1")%
  // An inference profile: the model's id alone fails in most regions.
  model = %env(MODEL, "eu.anthropic.claude-opus-5-5")%
// ...
// Without a key here, it signs in with the AWS credentials of where it
// runs, such as the role of a container.
BedrockModel(claude)
  Config
    region = {{ config.region }}
    model = {{ config.model }}
```

**The model.** For Claude, `model` is an inference profile: `global.`, or a part of the world such as `eu.` or `us.` that has the `region`, before the model's id on Bedrock. `aws bedrock list-inference-profiles --region eu-west-1` lists them. The names of Anthropic's own API don't work.

**Signing in.** The first of these that is there is used:

1. `apiKey`, a Bedrock API key, which is not one of Anthropic.
2. The variable `AWS_BEARER_TOKEN_BEDROCK` of the machine, also when the script gives an access key.
3. `accessKeyId` with `secretAccessKey`, and `sessionToken` for temporary ones. With only one of the two, every call is signed wrongly.
4. The default credentials of AWS. If there are none, the service starts, and the first call fails.

The role needs the permission `"bedrock:InvokeModelWithResponseStream"` for the model.

**Options that a model may refuse.** The defaults suit the current Claude models. For another, look up in AWS's model cards whether it has prompt caching and structured outputs, and set `promptCaching` or `structuredOutput` to `false` if not. `maxTokens` is 16000, which is more than some allow: `amazon.nova-pro-v1:0` gives at most 10000.

**Schemas.** With `structuredOutput`, Bedrock takes at most 12 optional and 16 nullable properties in a `Result`. The first call with a new schema can take 90 seconds before anything comes, so leave `timeout` at its 120 seconds, and give the agent more. Here `timeout` is the longest silence, also within a reply.

No test shows that the name, the credentials and the options work, since a mock replaces the whole block. Ask for one real call after you change them.
