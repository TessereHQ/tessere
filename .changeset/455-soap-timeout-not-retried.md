---
'@tessere/connector-soap': patch
---

The README and the manifest now say that a SOAP call that times out is never tried again, whatever `retryCount` and `idempotent` say.
