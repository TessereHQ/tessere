---
'@tessere/tessere': minor
'@tessere/tessere-cli': minor
---

`TESSERE_TELEMETRY_CAPTURE` and `TESSERE_TELEMETRY_CAPTURE_WHEN` reach the telemetry engine, so that an operator can capture the parameters, results and outputs of workflows and steps on their spans, off by default, and only on spans that failed unless `TESSERE_TELEMETRY_CAPTURE_WHEN` is `always`.
