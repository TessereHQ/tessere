## Work in this loop

```bash
tessere export components                 # the blocks this installation has
tessere export components --type DataStep # what one takes, also by path, as TestSuite.Test
tessere validate --script src/index.tess  # the main file, which covers its imports
tessere test --path .                     # every *.test.tess file below a folder
```

Look up each block before you write it: for a connector, `--type` also shows what a step sends and stores, and for a listener, the event and the reply of a test. Write the script and its tests together, and repeat `validate` and `test` until both are clean. **A script that validates can still be wrong**: the table below lists what `validate` doesn't see, and only a test that runs the code does. So test every branch.

- Write options as `--script file`. `--script=file` is refused, and a misspelt option is ignored without a word, so that `--olny one-test` runs every test.
- Warnings leave the exit code at 0, so read the output. Each one is a mistake.
- `validate` doesn't read the test files. `test` checks them, and the script too.

## Files

No command creates a project. Write the main script, which holds the root block, as `src/index.tess` unless the user names another path, and its tests beside it, as `src/index.test.tess`. Keep one file until it gets long. Then move whole blocks to files of their own, where they start at the first column, and bring each in where it stood, with a line `import "./workflow/price-stay.tess"`.

Variables for local runs go in `.env`, one `NAME=value` a line, in the folder you run the command from. Keep it out of version control.

## An example

This is the `Config` and a workflow of a script, directly in its root block:

```tess
Config
  // The environment gives text, also for a default.
  free_minutes = %env(FREE_MINUTES, "15")%
  garages
    - id = "station"
      per_hour = 3.5
      most = 24
    - id = "harbour"
      per_hour = 2
      most = 12
// ...
Workflow(price-stay)
  description = "What a stay in a garage costs."
  Params
    garage: string
    minutes: integer
      minimum = 0
    // Two letters and three digits: the whole text must match.
    badge?: string
      pattern = "[A-Z]{2}\\d{3}"
  Result
    found: boolean
    total?: number
    label?: string
  // On the span of each run in a trace, as tessere.telemetry.garage.
  Telemetry
    garage = {{ params.garage }}
  Steps
    DataStep(garage)
      resolver = {{ config.garages.find((garage) => garage.id === params.garage) }}

    // Ends the workflow with this result when find gave nothing.
    HaltStep(unknown)
      condition = {{ state.garage === null }}
      resolver
        found = false

    // Statements give their value with return.
    DataStep(total)
      resolver = {{
        if (params.badge !== undefined || params.minutes <= Number(config.free_minutes)) {
          return 0
        }
        const hours = Math.ceil(params.minutes / 60)
        return Math.min(hours * state.garage.per_hour, state.garage.most)
      }}

    // Without a resolver in Result, the last step's value is the result.
    DataStep(price)
      resolver
        found = true
        total = {{ state.total }}
        label = "{{ state.total.toFixed(2) }} euros"
```

And this is from its test file:

```tess
TestSuite
  description = "Parking"

  // The only variables that the tests see: never those of the machine.
  env
    FREE_MINUTES = "10"

  Test(rounds-up-to-the-hour)
    Workflow(@price-stay)
      params
        garage = "station"
        minutes = 61
    // An example: keys it leaves out aren't checked.
    Expect
      result
        total = 7
        label = "7.00 euros"
```

## The language

- **Layout.** Each level is exactly 2 spaces deeper, and each entry is on a line of its own. There are no braces, tabs, `;` or `#` comments: comments are `//` and `/* */`.
- **Entries.** A capitalized name is a block, or a collection of blocks, with its entries below it. `name = value` sets an attribute. `name: type` declares a property, and only in a schema, such as `Params` or `Result`.
- **Objects and lists.** An object is its name alone, with `key = value` lines below it, each of which may be an expression. A list is `[1, 2]`, or `- ` items, which a list of objects needs. Where an attribute takes an object, write it out rather than as one expression: `validate` checks its keys then.
- **Strings** are on one line, in `"` or `'`, and a `\` escapes as in JavaScript. Amounts of time are numbers of milliseconds, such as `5_000`.
- **References.** `@id` is an attribute's value (`workflow = @price-stay`), or the id of a block that stands for another (`Workflow(@price-stay)`). It means nothing in a string or an expression. What it refers to may come later, or be in another file.
- **Placeholders.** `%env(NAME)%`, which must be set, `%env(NAME, "default")%` and `%secret(NAME)%` stand only in the root block's `Config`, and only as a whole value. Everything else reads `config`, and `Config` itself only the keys above, and `process`, such as `process.cpus`, if the distribution gives it. `%file("page.html")%`, `%json("a.json")%` and `%yaml("a.yaml")%` stand where a literal may, with a path relative to their file.
- **Expressions.** `{{ }}` holds one expression, or statements with `return`, in the default engine at the end of this file, JavaScript unless it says otherwise. There is no `Date`, `new`, `function` or `while`, and what it reads can't be changed: `toSorted()`, not `sort()`. `"text {{ x }}"` is a template, which always gives text.
- **Helpers.** `util` has those that the end of this file lists. `util.std` has Tessere's own, in every distribution: `util.std.url.encode(text)` percent-encodes a value for a path segment or a URL of a script's own, `util.std.url.query({ q: params.q })` gives a query string, without `undefined` and `null`, `util.std.base64.encode(text)` and `decode(text)` Base64 of text, and `util.std.hash.sha256(text)` and `util.std.hmac.sha256(key, text)` a digest and an HMAC in lower-case hex, with `sha512` too, and `"base64"` or `"base64url"` as their last argument. A key of bytes, such as a secret in Base64 or the hex of another HMAC, says how it is written, with `encoding` beside it: `util.std.hmac.sha256(config.secret, text, { key: "base64", encoding: "base64" })`, where `key` is `"hex"`, `"base64"` or `"base64url"`. `hash.sha1` and `hash.md5` are only for a system that asks for them, never for security. There is no `encodeURIComponent`, and a value of a connector's `query` is encoded already.
- **Dates.** `util.std.date` has dates and times, in every distribution, and no current time: a workflow is given it. Each function takes ISO 8601 text, epoch milliseconds or a `Date`, and gives ISO text of the same kind: a plain date stays one, as `util.std.date.add("2026-01-31", { months: 1 })` is `"2026-02-28"`, and a date-time keeps its offset, or its time zone, as `[Europe/Amsterdam]`, across summer time. `diff(from, to, "days")` counts whole units from the first to the second, truncated; `compare` gives -1, 0 or 1; and `isBefore`, `startOf`, `toZone`, `toPlainDate(time, zone)`, `parts` and `format(time, "YYYY-MM-DD HH:mm", zone)`, with Day.js's tokens, do what they say. Text that isn't a date, such as `31-12-2026`, fails the expression: let a schema ask for a `date`, or ask `isValid`.
- **`Telemetry`** is a block of Tessere's, written as `Config` is, with its values below it, and as a listener's session is. It goes on a workflow, a step, a listener, a route and a command, and gives the block's span in a trace each value as `tessere.telemetry.<name>`, evaluated only while telemetry is on, once the block's work is done, also when it failed. Name what a trace is found by, such as an order's id, never what is personal; a name has no dot. Never write a lower-case `traced`: `validate` refuses it. The session's values need no naming: every span of the run and every exported record carries them, so keep credentials out of the session.
- **Names in scope.** `config` is everywhere, `params` and `state` in a workflow, and a block that gets an event adds its own, such as `request`. `validate` reports a name that isn't in scope, and lists those that are.
- **Schemas.** `note?: string` is optional, and `seats: integer = 1` has a default. An object takes only the properties it declares, and `null` needs `nullable = true`.
  - Types: `string`, `number`, `integer`, `boolean`, `any`, `"a" | "b"`, `[string]`, `map(number)`, `@line` for a `Schema(line)` in the root block, and the formats `email`, `uri`, `uuid`, `date`, `date-time`, `time`, `duration`, `hostname`, `ipv4` and `ipv6`.
  - An object is `address:` with its properties below it, and a list of objects `lines:` with an item `- sku: string` below it, whose other properties align with the first.
  - Keywords, on the lines below a property: `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `pattern`, `minItems`, `maxItems`, `uniqueItems`, `nullable`, `additionalProperties`, `sensitive` and `description`.

## What `validate` accepts and is still wrong

Nothing reports most of these when they run either: only a test that expects the right value finds them.

| Written                                      | What happens                                                                  | Write                                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `"${params.name}"`, `"http://%env(HOST)%"`   | That text                                                                     | `"{{ params.name }}"`; `host = %env(HOST)%` in `Config`, then `"http://{{ config.host }}"` |
| `total = "{{ params.n + 1 }}"`               | Text, such as `"2"`                                                           | `total = {{ params.n + 1 }}`, without the quotes                                           |
| `"Hello {{ params.name }}"`, without a name  | `Hello undefined`                                                             | `"Hello {{ params.name ?? 'you' }}"`                                                       |
| `pattern = "\d+"`                            | Matches the letter d: a string drops the `\`                                  | `pattern = "\\d+"`                                                                         |
| `config.debug`, from `%env(DEBUG, "false")%` | `"false"` counts as true, and `config.port + 1` is `"80801"`                  | `config.debug === "true"`, `Number(config.port) + 1`                                       |
| `state.typo`, `config.garages[0].typo`       | `undefined`: of `state` nothing is checked, and of `config` only its own keys | The id of a step above, and the key as it is written                                       |

## The installed command wins

The user may have another version, or a distribution of their organization's own with other blocks. Where `export components`, `validate` or a test run disagrees with this skill, follow the command.
