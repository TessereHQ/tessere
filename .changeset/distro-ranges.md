---
'@tessere/distro': minor
---

`tessere-distro init` and `update` widen the range `npm install` saves for a Tessere package within major 0, such as `^0.3.1`, which admits 0.3.x only, to `>=0.3.1 <1.0.0`, so that a distribution gets every later release of the major; `check` fails on such a range.
