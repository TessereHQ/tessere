---
description: >-
  Read it before you write a template in Mustache, for HTML, XML or the text of a message: choosing the engine, what it
  escapes, missing values and empty lists, the key that a section takes from around it, indentation, and what validate
  doesn't check.
---

# Templates in Mustache

A Mustache template gives text, and is a whole value. Its engine is chosen by the selector that the list of expressions at the end of SKILL.md gives for `@tessere/expression-mustache`: `mus` in the Standard Distribution, and in this chapter. In quotes, a selector is text: `"(mus){{ params.time }}"` is a template of the default engine, which gives `(mus)09:30`.

```tess
Result: string
  // The lines keep the indentation that they have in the script.
  resolver = {{ state.text.split("\n").map((line) => line.trim()).join("\n") }}
Steps
  // Mustache can't compute: JavaScript gives it what it shows.
  DataStep(appointment)
    resolver = {{
      const { services } = params.appointment
      return {
        ...params.appointment,
        minutes: services.reduce((sum, service) => sum + service.minutes, 0),
        // Each service has a note, or it would show the appointment's.
        services: services.map((service) => ({ ...service, note: service.note ?? "" }))
      }
    }}

  DataStep(text)
    resolver = (mus){{
      {{#state.appointment}}
      Dear {{{client}}},

      See you on {{day}} at {{time}}{{#stylist}}, with {{{stylist}}}{{/stylist}}, for {{minutes}} minutes:
      {{#services}}
      - {{{name}}}{{#note}} ({{{note}}}){{/note}}
      {{/services}}
      {{#note}}

      {{{note}}}
      {{/note}}
      {{/state.appointment}}

      {{{config.salon}}}
    }}
```

## Unlike JavaScript

- **It can't compute.** A tag holds a name or a dotted path, such as `services.length` or `services.0`, and nothing else: no operators, calls or `??`. Work out in a step before it what it shows. It has helpers on `util` only if that list gives them for its selector, and in the Standard Distribution it has none.
- **`{{name}}` escapes for HTML** `&`, `<`, `>`, `"`, `'`, `/`, `` ` `` and `=`: the `'` of O'Brien becomes `&#39;`, and a link `https:&#x2F;&#x2F;…`. In text that isn't HTML or XML, write `{{{name}}}` or `{{&name}}`. A template of JavaScript escapes nothing.
- **A value that is missing or `null` gives nothing,** where JavaScript writes `undefined` and `null`. Other values are written as JavaScript writes them: `1,2` for a list, `[object Object]`, `false`.
- **It is always text,** also `(mus){{ {{params.count}} }}`, which gives `"2"`.
- **It may span lines,** and is trimmed at both ends. A line that holds only a section's tag is left out, and the other lines keep the indentation that they have in the script, which HTML doesn't mind. For other text, trim them in JavaScript after it, as the `Result` above does.
- The template ends at the first `}}` that doesn't close a tag, such as one in JSON: write `} }` there.

## Sections

- `{{#name}}…{{/name}}` is written once for each item of a list, and once for any other value, but not for `false`, `0`, `""`, `null`, a missing value or `[]`: a count of 0 shows nothing. `{{^name}}…{{/name}}` is written only for those, and `{{.}}` is the item itself.
- **In a section, a name is looked up in its item first, then in each section around it.** In `{{#services}}` within `{{#state.appointment}}`, a service without a `note` shows the appointment's. Give each item the key in a step before, `""` if it has none, as above, or use another name at each level.

## What validate checks

A tag outside sections whose first name isn't in scope, such as `{{prams.time}}`, is an error, and so are partials (`{{> name}}`), `constructor`, `prototype` and `__proto__`, and a section that isn't closed. In a template without sections, a key that a schema doesn't have, such as `{{params.tiem}}`, is an error too. **Once a template has a section, only the keys of `config` outside sections are checked,** and no name inside a section: a misspelt `{{stylst}}` leaves a gap. So test each optional part both with and without a value, and compare the whole text.
