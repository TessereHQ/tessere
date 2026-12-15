---
description: >-
  Read it before you write an expression that is more than a path such as params.name: what JavaScript there is between
  {{ and }}, what is missing without a word from validate, why sort and push fail, and what text, numbers, dates,
  undefined and null become.
---

# Expressions in JavaScript

An expression is one JavaScript expression, or statements that give their value with `return`:

```tess
DataStep(projects)
  resolver = {{
    const minutes = {}
    for (const { project, time } of state.entries) {
      const [hours, rest] = time.split(":").map(Number)
      minutes[project] = (minutes[project] ?? 0) + hours * 60 + rest
    }
    return Object.entries(minutes)
      .map(([project, total]) => ({
        project,
        minutes: total,
        cost: Math.round(total * config.cents_a_minute) / 100
      }))
      .toSorted((a, b) => b.minutes - a.minutes)
  }}
```

- A path without a `return`, such as an `if` that doesn't hold, gives `undefined`. `validate` warns only when there is no `return` at all and the body can run past its end, so not about one that only throws.
- An object needs parentheses only in an arrow function, `(x) => ({ id: x.id })`.
- A variable can't have the name of something in scope, such as `state`, `params` or `config`.
- `tessere export components --type` says which attributes take an expression, and when it is evaluated. One evaluated at the start reads only `config`.

## What there is

Arrow functions, `const` and `let`, `if`, `switch`, `for (const x of list)`, `try`, `throw "text"`, template literals, spread, destructuring, `?.` and `??` work, and so do the methods of text, numbers and lists, such as `padStart`, `toFixed` and `at`. Besides the names in scope there are `Math`, `JSON`, `Object`, `Array`, `Number`, `String`, `Boolean`, `parseInt` and `parseFloat`, and `util`, with the helpers that this distribution chose: the list at the end of SKILL.md has them all.

`validate` refuses everything else, such as `function`, `new`, `while`, `for (;;)` and `await`, and the names `Date`, `RegExp`, `Map`, `Set`, `Error`, `Promise`, `Intl`, `fetch`, `console`, `isNaN`, `isFinite`, `encodeURIComponent` and `decodeURIComponent`. `Number.isNaN` and `Number.isFinite` are there.

**It doesn't see these, which fail when they run:**

- `Object` has only `keys`, `values`, `entries` and `fromEntries`. For `Object.assign`, write `{ ...a, ...b }`, and for `Object.groupBy`, fill an object in a loop, as above.
- `Math` has no `random`, and nothing gives the current time.
- **`key in object` and `object[key]` also find what every object inherits,** such as `constructor`, which a client may well send. Look a key from outside up with `Object.keys(prices).includes(key)`, or with `find` in a list.
- **What an expression is given can't be changed.** `params.lines.sort()`, `.reverse()` and `.push(x)` throw. Write `params.lines.toSorted()`, `.toReversed()` and `[...params.lines, x]`. A copy by spread is one level deep: the objects in it are still the originals.

A regular expression that holds a quote or an escaped `/` gives the error `Unterminated expression`. Use a method of text there, such as `text.replaceAll("/", "-")`.

## Text, numbers and dates

```tess
Config
  // Text, as everything from the environment.
  rate = %env(RATE, "80")%
  // Evaluated once, when the service starts.
  cents_a_minute = {{ Number(config.rate) * 100 / 60 }}
```

- What comes from outside as text stays text, such as the environment, until you convert it with `Number(...)` or `=== "true"`: `config.rate + 1` is `"801"`.
- `toFixed(2)` gives text. For a number, write `Math.round(x * 100) / 100`.
- Dates are text. Those in one format, such as `2026-03-01`, compare with `<` and sort as they should:

```tess
DataStep(entries)
  resolver = {{ params.entries.filter((entry) => entry.day <= params.until) }}
```

## Nothing, and templates

```tess
DataStep(result)
  resolver
    title = "Hours for {{ params.client ?? 'the office' }}"
    projects = {{ state.projects }}
    // undefined for an empty list, so that the key is left out.
    last = {{ state.entries.map((entry) => entry.day).toSorted().at(-1) }}
```

- `undefined` counts as left out: an object doesn't have a key with that value, and a schema applies its default. `null` is a value, which a schema refuses unless the property says `nullable = true`.
- `"Hours for {{ x }}"` is a template, which gives text, also for a number alone. In it, `undefined` and `null` become those words, a list its items with commas, and an object `[object Object]`: write `?? ""`, `.join(", ")` or `JSON.stringify(x)`.
- Inside the braces, use the other kind of quotes than the template's own. A template is on one line.
