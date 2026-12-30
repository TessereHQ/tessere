---
'@tessere/listener-schedule': minor
---

**Breaking:** A cron expression with a stepped range that ends outside its field, such as `1-60/10 * * * *` or `0 1-24/2 * * *`, is now refused when the service starts, where it used to be accepted. End the range within the field, as `1-59/10` or `1-23/2`. Updates `croner` to `^11.2.0`.
