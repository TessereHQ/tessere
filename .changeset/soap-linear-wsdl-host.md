---
'@tessere/soap': patch
---

A SOAP server that serves its WSDL without a `publicUrl` answers at once, whatever the request's `Host` header holds. A header with a long run of slashes slowed each answer.
