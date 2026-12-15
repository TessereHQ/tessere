---
description: >-
  Read it before you write or change an expression in CoffeeScript: choosing the engine, what it shares with
  JavaScript, == and values left out, calls without parentheses, the value of a loop, of and in, layout, and what is
  refused.
---

# Expressions in CoffeeScript

Its engine is chosen by the selector that the list of expressions at the end of SKILL.md gives for `@tessere/expression-coffeescript`: `pour` in the Standard Distribution, and in this chapter. It is CoffeeScript 2, which the JavaScript engine checks and runs once it is compiled, with the same names in scope, the same helpers on `util`, the same refusals, such as `new`, `Date` and `this`, and the same failures when it runs, such as `sort()` on what it is given. The chapter on JavaScript has those. A template in quotes is always the default engine's: write CoffeeScript's `"#{name}"` inside the expression.

```tess
DataStep(price)
  resolver = (pour){{
    subtotal = 0
    subtotal += service.price for service in params.services
    rate = switch
      when not params.member then 0
      # From the tenth visit on.
      when params.visits >= 9 then 0.2
      else 0.1
    discount = subtotal * rate
    surcharge = if params.time >= "18:00" then (subtotal - discount) * Number(config.evening_surcharge) else 0
    # The last expression is the value: an object, without braces.
    subtotal: subtotal
    discount: discount
    surcharge: surcharge
  }}
```

## Where it surprises

- **The value is that of the last expression,** without `return`, which still ends it early: `return 0 if params.services.length is 0`. A loop at the end gives the list of what its body gave each time. An `if` without `else` at the end gives `undefined`, which counts as left out, and `validate` doesn't warn of it, as it does of a body of JavaScript without `return`.
- **`==` is `===`,** so `params.member == null` is false when the key is left out. Write `params.member?` for "is there", and `params.member ? false` for JavaScript's `??`.
- **A call without parentheses takes everything after it:** `Math.round x * 100 / 100` is `Math.round(x * 100 / 100)`, a whole number. Write `Math.round(x * 100) / 100`. The `Result` of the script rounds that way:

```tess
resolver = (pour){{
  { subtotal, discount, surcharge } = state.price
  round = (amount) -> Math.round(amount * 100) / 100
  # Without parentheses, a call takes all after it.
  subtotal: subtotal
  discount: round discount
  surcharge: round surcharge
  total: round subtotal - discount + surcharge
}}
```

- **`in` looks in a list, and `of` for a key,** which is JavaScript's `in`: `"constructor" of prices` is true for any object. Look up a key from outside with `Object.keys(prices).includes(key)`, and loop over keys with `for own key, value of object`.
- `%%` gives a remainder with the sign of the divisor, so never a negative one for a positive divisor, `//` divides and rounds down, and comparisons chain, as in `1 < x < 3`.
- A variable can't have the name of something in scope, also in `catch`: `state = 1` is refused, and so is `catch error` in a test, where `error` is in scope.

## Layout

- **Start the code on the line after `{{`,** and indent its lines alike: they keep the indentation that they have in the script, and a block is indented further below the line that opens it.
- **The expression ends at the first `}}`,** also in a string or a comment: write `{ a: { b: 1 } }` with spaces, or leave the braces out.
- `#` starts a comment, and `###` a block of them.

## Refused

`while`, `until` and `loop`, for which `for` loops over a list or a range such as `[1..5]`, and JavaScript between backticks. `validate` reports these, and the refusals of JavaScript, at their place in the CoffeeScript, but a name that isn't in scope, such as `Date` or a misspelt variable, at the `{{` of the expression.
