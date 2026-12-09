# @tessere/distro

## 0.2.0

### Minor Changes

- [#299](https://github.com/TessereHQ/tessere/pull/299) [`188e444`](https://github.com/TessereHQ/tessere/commit/188e44435afe2d8c761cc1d8dd319ff49774511a) Thanks [@northern](https://github.com/northern)! - `tessere-distro init` and `update` widen the range `npm install` saves for a Tessere package within major 0, such as `^0.3.1`, which admits 0.3.x only, to `>=0.3.1 <1.0.0`, so that a distribution gets every later release of the major; `check` fails on such a range.
