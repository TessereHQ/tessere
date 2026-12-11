---
'@tessere/soap': patch
---

A SOAP server checks the digits of a long `xs:decimal` value at once. A value with a long run of zeros in its fraction could hold the server for seconds, or minutes for a large request.
