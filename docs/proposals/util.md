# Proposal: helpers from the distribution

Status: implemented, 2026-12-11. Its requirements are in the specification (section 14); its open questions (section 13) are not yet among the specification's.

This proposal lets a distribution decide what its expressions find on `util`. Today `util` is the JavaScript engine's own: lodash, `jsonpath`, `date`, `base64` and `uuid`, the same in every distribution (EXJS-010). With this proposal, the distribution's builder mounts helpers on an expression engine's entry in `services.yaml`: the standard ones, all of lodash, or functions of the distribution's own, such as an organization's formats. Each engine decides whether it takes helpers and how its expressions call them, and CoffeeScript, which runs on the JavaScript engine, is given that engine in `services.yaml`, and shares its helpers.

It answers [OQ-26](../../SPEC.md#oq-26-helpers-from-the-distribution). It is written for the people who review changes to the [specification](../../SPEC.md): engineering, and the BA/EA product side. Section 14 lists the requirements it added to the specification.

## Contents

1. [Summary](#1-summary)
2. [Helpers in services.yaml](#2-helpers-in-servicesyaml)
3. [Engines that depend on engines](#3-engines-that-depend-on-engines)
4. [What scripts see](#4-what-scripts-see)
5. [Determinism](#5-determinism)
6. [Synchronous helpers](#6-synchronous-helpers)
7. [Safety](#7-safety)
8. [The editor](#8-the-editor)
9. [How it works](#9-how-it-works)
10. [Changes to existing packages](#10-changes-to-existing-packages)
11. [Alternatives considered](#11-alternatives-considered)
12. [Phases](#12-phases)
13. [Open questions](#13-open-questions)
14. [Accepting the proposal](#14-accepting-the-proposal)

## 1. Summary

Every JavaScript expression can use `util`, which the JavaScript engine builds into itself (`packages/components/expression-javascript/src/Builtins.ts`): a curated lodash, `jsonpath`, `date`, `base64` and `uuid`. CoffeeScript has the same `util`, because it runs on a JavaScript engine of its own, which it creates inside itself. Mustache has none. A distribution can't change any of it: it can't add an organization's helpers, can't offer all of lodash or none of it, and can't give its templates any.

With this proposal:

- **The builder mounts the helpers.** An expression engine's entry in `services.yaml` takes `util`: each name the expressions write after `util.`, and the export of a module that gives it. What is on `util` is the builder's choice, and only that.
- **Each engine takes helpers its own way, or not at all.** A JavaScript expression calls a helper with arguments. A Mustache template calls one as a lambda, with the text of a section. An engine that takes no helpers refuses `util`.
- **Engines that depend on engines say so.** CoffeeScript is given the JavaScript engine as an argument, `args: ['@JavaScriptExpressions']`, and uses its helpers and its limits. It can still be the default engine.
- **The libraries are the distribution's.** What `Builtins.ts` holds today moves to the Standard Distribution's own source, and lodash, Day.js and jsonpath-plus to its dependencies. It mounts them on its JavaScript engine, so its scripts see no change. Tessere itself keeps only the mechanism, in `@tessere/core`, and depends on no library of helpers.

```yaml
services:
  JavaScriptExpressions:
    class: '@tessere/expression-javascript#ExpressionEngine'
    util:
      lodash: '@tessere/tessere/util#lodash'
      jsonpath: '@tessere/tessere/util#jsonpath'
      date: '@tessere/tessere/util#date'
      base64: '@tessere/tessere/util#base64'
      uuid:
        from: 'node:crypto#randomUUID'
        varies: true
        description: A random UUID, different on every run.
      slugify: './lib/util.js#slugify'

  CoffeeScriptExpressions:
    class: '@tessere/expression-coffeescript#ExpressionEngine'
    args: ['@JavaScriptExpressions']

  MustacheExpressions:
    class: '@tessere/expression-mustache#ExpressionEngine'
    util:
      upper: './lib/mustache.js#upper'

expressions:
  default: js
  engines:
    js: '@JavaScriptExpressions'
    pour: '@CoffeeScriptExpressions'
    mus: '@MustacheExpressions'
```

## 2. Helpers in services.yaml

`util` is an entry of a shared service that is an expression engine, beside its `class`, `args` and `scope` (CORE-024). Each of its names is a helper, in one of two forms:

| Form  | Written as                                                     | Gives                                                                             |
| ----- | -------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Short | `slugify: './lib/util.js#slugify'`                             | The export `slugify` of the module, as `util.slugify`                             |
| Long  | `uuid:` with `from`, and optionally `description` and `varies` | The same, with a description for people and what differs between runs (section 5) |

- **The module** is written `<module>#<export>`, as a service's `class` is, and found the same way: as Node.js finds it from the folder of `services.yaml`. That is a package the distribution depends on, such as `'lodash#default'`, or a file of the distribution's own, such as `'./lib/util.js#slugify'`, which its `files` must include to be published.
- **The name** must be a JavaScript identifier, since an expression writes `util.<name>`.
- **The value** is the builder's choice: a function; an object whose values are functions, or objects of them, at any depth; or a function with functions as its properties, as lodash's `_` is. So `everything: 'lodash#default'` mounts all of lodash, and `util.everything.groupBy` is its `groupBy`. A value of another kind, such as lodash's `VERSION`, is offered as data, read-only. An object's own properties are mounted, not those of its prototype, so a helper is a plain function, or a plain object of them, not the instance of a class.
- **`description`** is for people: the distribution's export carries it (section 8).

The distribution's own helpers are plain modules:

```js
// lib/util.js
export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
```

```text
DataStep(slug)
  resolver = {{ util.slugify(params.title) }}
```

**When it is checked.** Helpers are loaded when the service definition is, by `tessere run`, `tessere validate` and `tessere test`, and by `tessere-distro check`, which loads the definition (DIST-010). Each of these is an error that names the engine's service and the helper: a module that isn't there, or an export it doesn't have; a name that isn't an identifier; an async function (section 6); a path in `varies` that the helper doesn't have; and `util` on the entry of an engine that takes no helpers, which says so, as in `Cannot create the shared service 'XPathExpressions': it takes no util`.

**Keeping it.** `util` is the builder's, as the system log's sinks are: `tessere-distro update` never changes a service that is there (DIST-009), so it keeps `util` as it is written. `tessere-distro init` mounts one helper on the JavaScript engine it sets up, `uuid` from Node.js's `node:crypto`, and adds no library: the libraries are the builder's to choose.

## 3. Engines that depend on engines

CoffeeScript is compiled to JavaScript, which the JavaScript engine checks and evaluates (EXCS-001), in a mode for compiled code that accepts what CoffeeScript's compiler writes and people may not, such as function expressions (EXJS-005). Today the CoffeeScript engine creates that JavaScript engine inside itself, and `npm` installs `@tessere/expression-javascript` with it. `services.yaml` doesn't show the link, which did no harm while the JavaScript engine had nothing to configure. Once helpers are mounted on it, CoffeeScript must use the same ones, so the link must be real.

The JavaScript engine is given to CoffeeScript as an argument, as any shared service is given to another (CORE-024):

```yaml
services:
  JavaScriptExpressions:
    class: '@tessere/expression-javascript#ExpressionEngine'
    util:
      lodash: 'lodash#default'
  CoffeeScriptExpressions:
    class: '@tessere/expression-coffeescript#ExpressionEngine'
    args: ['@JavaScriptExpressions']

expressions:
  default: pour
  engines:
    pour: '@CoffeeScriptExpressions'
```

- **It is the instance with the helpers.** The engine with its `util` is the shared service, so the argument gives CoffeeScript the JavaScript engine's helpers and limits. CoffeeScript checks and evaluates with that engine's mode for compiled code, `compiled()`, which keeps them.
- **It can't be left out.** A definition that names a shared service it doesn't declare is an error when it is loaded, and so is a service that depends on itself, as for every argument. `CoffeeScriptExpressions` without its argument is an error too, which says what to add.
- **CoffeeScript can be the default.** The JavaScript engine is a shared service whether or not an indicator names it. Without `js` in `engines`, as above, scripts write CoffeeScript only, and the JavaScript engine is CoffeeScript's alone.
- **Its helpers are the JavaScript engine's.** `util` on CoffeeScript's own entry is an error, since CoffeeScript takes none of its own: they are mounted on the JavaScript engine.
- **`tessere-distro update` wires it.** CoffeeScript's manifest declares the argument with its service (CORE-044), so `update` writes it. `update` doesn't remove a service another one refers to (DIST-009), and when a distribution depends on `@tessere/expression-coffeescript` without `@tessere/expression-javascript`, it names the missing `@JavaScriptExpressions` and says to add the package that declares it, rather than write a definition that doesn't load.

## 4. What scripts see

### JavaScript and CoffeeScript

`util` holds what the builder mounted, read-only, and an expression calls its functions with arguments, as today:

```text
DataStep(by-country)
  resolver = {{ util.lodash.groupBy(params.users, "country") }}
```

- **A name that isn't mounted** is an error when the script is validated, which lists those that are: `util has no 'slug'. It has: lodash, jsonpath, date, base64, uuid, slugify`.
- **Without helpers,** `util` isn't a name of the engine, and an expression that uses it is `DSL_UNKNOWN_NAME`, as for any name that isn't in scope.
- **The rest is as today.** An expression can't declare `util` (DSL-110), and a component can't put a name `util` in scope where the engine has helpers, since the engine reserves it. The limits of the engine apply to what it reaches through `util`: `util.lodash.groupBy.constructor` is refused (EXJS-003).

In the Standard Distribution, `util` holds what it holds today, with the same behavior, and `util.uuid()` is still an error in a workflow's `Steps` and `Result`.

### Mustache

Mustache has no calls with arguments. It has lambdas: a tag that names a function calls it, and renders what it gives; a section that names one calls it, and if it gives a function, calls that with the section's text and a function that renders text in the template's context. `this` is the template's view, as mustache.js does it. Helpers for Mustache are written for that:

```js
// lib/mustache.js
export const upper = () => (text, render) => render(text).toUpperCase();
```

```text
body = (mus){{
  <h1>{{#util.upper}}Hello {{params.name}}{{/util.upper}}</h1>
}}
```

A helper written for JavaScript, such as lodash's `groupBy`, is of no use to Mustache, which can't give it arguments. That is why helpers are mounted on an engine, not on all of them. A template checks what it reads of `util` as a JavaScript expression does: a top-level tag or section that names a helper that isn't mounted is an error. The Standard Distribution mounts none on Mustache, so its templates have no `util`, as today.

### Other engines

An organization's engine takes helpers by implementing `withUtil` (section 9), and decides how its expressions call them. One that doesn't takes none.

## 5. Determinism

A durable workflow replays its steps and its result, so an expression there must give the same value on every run (DUR-005), and the DSL refuses one that its engine reports as varying (DSL-102). Today the JavaScript engine knows that `util.uuid` varies. With helpers from the builder, only the builder knows, and says so with `varies`:

- **`varies: true`:** the helper, and everything under it, gives a different value on each run, as `uuid` does.
- **`varies: [<path>, ...]`:** these members of the helper do. Mounting all of lodash, the builder names those that vary:

  ```yaml
  lodash:
    from: 'lodash#default'
    varies: [random, shuffle, sample, sampleSize, now, uniqueId]
  ```

The engine reports an expression as varying when it reads a member that varies, or when it reads `util`, or a helper, as a whole or by a key only known at run time, while something under it varies, as the JavaScript engine does today for `util.uuid`. The DSL then refuses it where it refuses any such expression, without a change of its own. A Mustache template that names a helper that varies is reported the same way.

The system can't check what `varies` says: a helper that varies without saying so passes validation, and a workflow that replays it gets another value. The docs say so where they describe `varies`, and section 13 asks whether a module should be able to say it of its own functions. The standard `lodash` leaves out what varies, as it does today, and the Standard Distribution marks `uuid`.

## 6. Synchronous helpers

An expression gives its value at once: the JavaScript engine refuses `async` (EXJS-001), and Mustache renders a template in one pass. A helper that gives a promise would give the promise itself as the value, unresolved, so helpers must give their values synchronously:

- **When the helpers are loaded,** an async function, or an async generator, among a helper's members at any depth is an error, which names its path: `util.lookup is an async function: a helper must give its value synchronously`.
- **When an expression runs,** a function that gives a promise anyway, as a plain function can, fails the expression: `util.lookup gave a promise: a helper must give its value synchronously`.

What reaches another system is a connector's work, or a step's, which runs asynchronously, and shows in the execution's events, its spans and the debugger. A helper computes.

## 7. Safety

Expressions are protected against mistakes in scripts and against data from outside, not against the people who write them (NFR-003, [OQ-2](../../SPEC.md#oq-2-expression-language)). Helpers are the distribution's code, trusted as its components are: they run with the service's access.

- **Copies.** Expressions get frozen copies of the helpers, made when the engine takes them. The builder's own objects are never frozen or changed, and an expression can't change a helper for the next one.
- **The engines' guards.** What a script reaches through `util` is checked as everything else it reaches is: `constructor`, `prototype`, `__proto__` and the like are refused, by the JavaScript engine (EXJS-003) and by Mustache (EXMU-002).
- **What a helper does is its own.** lodash's `template` compiles text to code, and its `get` reads properties by a path that no guard sees (as EXJS-003's status says today). The standard `lodash` leaves out `template` and the functions like it, as it does today. A builder who mounts all of lodash offers them, and the docs say so.

## 8. The editor

The VS Code extension checks expressions with its own copies of the standard engines (`packages/vscode/src/Engines.ts`), and reads the distribution only through its export, `tessere export components --json`. The export gains each engine's `util`: what is mounted, by name, with each member's kind, `description` and `varies`, but no code. The extension gives its copies stand-ins built from it, which throw if they are called, since the editor checks expressions and doesn't evaluate them. So the editor reports a helper that isn't mounted, and one that varies in a workflow's steps, as `tessere validate` does.

The export's format stays 1: a reader that doesn't know `util` leaves it out (`readExport`). An export without it, for a JavaScript engine, comes from a distribution of before this proposal, whose engine had the standard helpers built in: the extension then gives its copy those, as that engine had.

Completion and hover inside expressions, which would show the descriptions, wait for [the language server proposal](language-server.md)'s completion in expressions (section 13).

## 9. How it works

### Core

`@tessere/core` gives the contract (CORE-035) and the types, in `src/Expression.ts` and a new `src/Util.ts`:

```ts
/** A helper that a distribution mounts on an engine's `util`, loaded (CORE-051). */
export type UtilEntry = {
  readonly value: unknown;
  readonly description?: string;
  /** True, or the paths of the members that give a different value on each run (DUR-005). */
  readonly varies: boolean | readonly string[];
};

export type Util = Readonly<Record<string, UtilEntry>>;

/** What an engine's expressions find on `util`, without its code: for the export and the editor. */
export type UtilDescription = Readonly<Record<string, UtilMember>>;

export type UtilMember = {
  readonly kind: 'function' | 'object' | 'value';
  readonly description?: string;
  readonly varies?: true;
  readonly members?: UtilDescription;
};

export interface IExpressionEngine {
  // scan, check and compile, as today

  /** This engine, with these helpers as `util`. An engine without it takes none. */
  withUtil?(util: Util): IExpressionEngine;

  /** What its expressions find on `util`, when it has helpers. */
  readonly util?: UtilDescription;
}
```

Three functions serve every engine and tool, so that none writes its own: `mountUtil`, which checks a `Util` and gives its frozen copies with their `UtilDescription` (section 7); `readUtil`, which says whether a path an expression reads of `util` is mounted, listing what is when it isn't, and whether it can reach a helper that varies; and `standInUtil`, which gives stand-ins for a description, for the editor (section 8). Each function of the copy calls the original with the `this` its caller gives, so that a Mustache lambda gets the view, and fails when it gives a promise (section 6).

### The service locator

`readDefinition` accepts `util` on a service's entry (`packages/runtime/src/ServiceLocator.ts`). `createServices` creates the service from its `class` and `args` as today, then, if the entry has `util`, loads each helper with the same `load` that loads a `class`, checks what section 2 lists, and calls `withUtil`. What `withUtil` gives is the shared service: the one that `expressions.engines` registers, and that `@JavaScriptExpressions` gives as an argument. `loadWiring`, which loads only the engines and `process` for tools such as `tessere validate`, does the same, with the services an engine refers to. `Runtime.export` puts each registered engine's `util` into the export.

A distribution wired in TypeScript (FW-011) calls `withUtil` on its engines itself: nothing else is needed for it.

### The engines

- **JavaScript.** `BUILTINS` keeps the language's helpers, `Math`, `JSON` and the like, and loses `util`. `withUtil` gives an engine with `util` among its own names, whose value is the copy; the reserved name and DSL-110 work as today. The analyzer takes the paths that vary from the helpers' `varies` instead of its `VARYING_PATHS` (`Analyzer.ts`), and reports a member that isn't mounted. `compiled()` gives the same engine in the mode of EXJS-005, with the same helpers. lodash, jsonpath-plus and dayjs leave the package's dependencies.
- **CoffeeScript.** Its constructor takes the JavaScript engine, which must be `@tessere/expression-javascript`'s, and refuses another, saying so. It translates with that engine's names, and checks and evaluates with its `compiled()`, as it does today with the engine it creates. Its `util` is the JavaScript engine's. It has no `withUtil` of its own.
- **Mustache.** `withUtil` gives an engine that puts the copy in each template's view as `util`. Its check leaves `util` out of what a template reads, as the JavaScript engine leaves out its own names, and reports a helper that isn't mounted, and one that varies, for the top-level tags and sections that name one.

### The standard helpers

The helpers are the distribution's, and so are the libraries they come from: no package of Tessere holds them. A module of Node.js, such as `node:crypto`, is found as a package is, so a helper that Node.js has needs no file.

The Standard Distribution's are in its own `src/util.ts`, which exports `lodash`, `jsonpath`, `date`, `base64` and `uuid`, moved from `Builtins.ts` with their tests and their behavior: lodash without the functions that compile text, reach its internals, run later or vary; `jsonpath` with jsonpath-plus's safe evaluation of filters; `date` in UTC, which needs a value; `base64` for strings. lodash, Day.js and jsonpath-plus become its dependencies. Its `package.json` exports the file as `@tessere/tessere/util`, and its `services.yaml` mounts the five by that name on its JavaScript engine, as it names a component's class, `uuid` marked `varies`, gives CoffeeScript its argument, and mounts nothing on Mustache. Its SPEC gives them as requirements of its own.

`packages/qa` mounts the whole of lodash as it is, `lodash#default`, with the functions that vary listed, and `uuid` from `node:crypto`, so that its tests cover both a library mounted whole and a module of Node.js.

## 10. Changes to existing packages

| Package                            | Change                                                                                                                                                                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tessere/core`                    | `Util`, `UtilEntry`, `UtilDescription` and `UtilMember`; `withUtil` and `util` on `IExpressionEngine` (CORE-035); `mountUtil`, `readUtil` and `standInUtil`                                                                                             |
| `@tessere/runtime`                 | `util` on a service's entry: loading, from a package, a file or a module of Node.js, checking and `withUtil`, in `createServices` and `loadWiring`; each engine's `util` in the export                                                                  |
| `@tessere/dsl`                     | `util` on an engine of `DistributionExport`, which `readExport` keeps; the message of DSL-102 no longer names `util.uuid()`, which a distribution may not have                                                                                          |
| `@tessere/expression-javascript`   | No `util` of its own; `withUtil`, `util` and `compiled()`; what varies from `varies`; a member that isn't mounted reported; lodash, jsonpath-plus and dayjs no longer dependencies                                                                      |
| `@tessere/expression-coffeescript` | Takes the JavaScript engine as its argument, declared in its manifest; its `util` is that engine's                                                                                                                                                      |
| `@tessere/expression-mustache`     | `withUtil` and `util`: helpers as lambdas, in the view, checked                                                                                                                                                                                         |
| `@tessere/distro`                  | `init` mounts `uuid` from Node.js and gives CoffeeScript its argument; `update` says to add `@tessere/expression-javascript` for CoffeeScript                                                                                                           |
| `@tessere/tessere`                 | The standard helpers, from `Builtins.ts`, in its own `src/util.ts`, with lodash, Day.js and jsonpath-plus as its dependencies; mounts the five on its JavaScript engine, and gives CoffeeScript its argument                                            |
| `@tessere/vscode`                  | Gives its copies of the engines stand-ins from the export's `util`, and the standard helpers for an export without it; builds CoffeeScript on its JavaScript engine                                                                                     |
| `packages/qa`                      | The whole of lodash and `uuid` from Node.js; scripts with helpers of its own, end to end                                                                                                                                                                |
| Docs                               | [Building a distribution](../distro.md) gains a section on `util`, as it has one on `process`; the [Reference](../reference.md) and the [User Guide](../user-guide.md) say that `util` is the distribution's, and what the Standard Distribution mounts |

## 11. Alternatives considered

- **A `util` of the system, in every expression.** The runtime would give the same helpers to every engine, under a name it reserves. But engines call helpers in different ways, so the same functions suit one engine and not another: lodash is of no use to Mustache, and a lambda is of none to JavaScript. It would also need a wrapper around every engine, and the DSL to know `util`'s shape, where the engine already reports what an expression reads and whether it varies (CORE-035).
- **A top-level `util` that names one shared service,** as `process` does. It has the same problem, and a builder who wants helpers from two packages would write a class to combine them.
- **A `depends` key,** `depends: ['@JavaScriptExpressions']`. It would say that the JavaScript engine is created first, but CoffeeScript still couldn't reach it. An argument does what it would, and gives the instance.
- **CoffeeScript keeping its own JavaScript engine,** with `util` repeated on its own entry. The two lists would drift apart, and the link would still not show.
- **References to modules in `args`,** such as `args: [{ lodash: '%import(lodash#default)%' }]`. It would add no key to a service's entry. But each engine would read its helpers from its own arguments, so `varies`, the checks of section 2 and the export would be each engine's to do, and a reader of `services.yaml` would see an engine's arguments, not its helpers.
- **The standard helpers kept in the JavaScript engine,** with an option to add more. A distribution couldn't offer fewer, or another lodash, and the engine would keep their dependencies.
- **A package of standard helpers,** `@tessere/util`, which distributions would mount from. It would make lodash, Day.js and jsonpath-plus dependencies of Tessere's own, chosen for every distribution, where they are one distribution's choice. A distribution that wants the Standard Distribution's helpers copies `src/util.ts`.
- **Helpers declared in manifests,** which `tessere-distro update` mounts, as it registers engines. The helpers are the builder's choice, not a package's (section 13).

## 12. Phases

Each phase can be released on its own, with its tests and documentation. Phase 2 depends on phase 1, and phase 3 on phase 2.

| Phase                                      | Delivers                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Engines that depend on engines          | CoffeeScript given the JavaScript engine as its argument, declared in its manifest; the Standard Distribution, `packages/qa`, `init` and `update`'s message; the extension building CoffeeScript on its JavaScript engine. Breaking for a distribution that wires CoffeeScript without the argument                 |
| 2. Helpers for JavaScript and CoffeeScript | The contract and the locator; the standard helpers in the Standard Distribution; the JavaScript engine without helpers of its own, and CoffeeScript using its helpers; `varies`; the export and the editor; the distributions mounting the standard helpers; the docs. Breaking for a distribution that mounts none |
| 3. Helpers for Mustache                    | `withUtil` for Mustache, its checks and the docs                                                                                                                                                                                                                                                                    |

Each phase is tested with stand-ins (NFR-017): the locator with a module of helpers that the test writes to a temporary folder, each engine with and without helpers, and the extension with an export of the test's own. End to end, in `packages/qa` (NFR-019), `util.uuid()` in a workflow's step is still refused, and a helper of the distribution's own works in JavaScript and CoffeeScript, and in phase 3 in Mustache.

## 13. Open questions

- **A module that marks its own functions.** A builder who mounts `uuid` without `varies: true` breaks the replay of durable workflows without an error (section 5). A module could say which of its functions vary, for the locator to read, such as by an export of their names. Recommended: not now: `init` writes `varies` for `uuid`, and the docs warn. Revisit if distributions mount helpers that vary often.
- **Helpers declared by packages.** Should a package's manifest be able to declare helpers that `tessere-distro update` mounts, as it registers an engine (CORE-044)? Recommended: no. What is on `util` is the builder's choice, and a package that wants its helpers used says in its README how to mount them.
- **Helpers in tests.** A test pins `process` so that it gives the same result on every machine (CORE-045). Should it be able to replace a helper that varies, such as `uuid`, so that a test can expect its value? Related: [OQ-48](../../SPEC.md#oq-48-ids-that-differ-on-every-run).
- **Completion and hover.** The export carries each helper's description. Should the editor offer `util.` completion and show descriptions on hover? This waits for completion inside expressions ([the language server proposal](language-server.md)).

## 14. Accepting the proposal

The specification holds the proposal's requirements:

- **The core SPEC:** CORE-035 gains `withUtil` and `util`, which an engine MAY implement; CORE-024 names `util` among what a service's entry may have; and **CORE-051** (MUST) gives the rules of section 2: how helpers are found and loaded, what they may be, `varies`, that they are synchronous, and the errors, among them `util` on an engine that takes none.
- **The JavaScript engine's SPEC:** EXJS-010 says that the engine offers the language's helpers and no `util` of its own, and EXJS-011 that what varies is what `varies` says; **EXJS-012** (MUST) gives `withUtil`, the members that aren't mounted, and `compiled()`.
- **The CoffeeScript engine's SPEC:** EXCS-001 says that the engine is given the JavaScript engine, and uses its helpers.
- **The Mustache engine's SPEC:** **EXMU-004** (MUST) gives helpers as lambdas, and their checks.
- **The DSL SPEC:** DSL-092's line on helpers says that `util` holds what the distribution mounts on an engine.
- **The distro SPEC:** **DIST-012** (MUST) says that `init` mounts `uuid` from Node.js on the JavaScript engine, and no library, and section 3 that `update` keeps `util` as it is written, and what it says for CoffeeScript without the JavaScript engine.
- **The Standard Distribution's SPEC:** **RT-020** to **RT-025** (MUST): the helpers it mounts, and what each leaves out.
- **SPEC.md:** DUR-005's note on helpers says that a helper marked `varies` is the exception, not `util.uuid()`; and OQ-26 is resolved. The questions of section 13 become open questions once the proposal is accepted.
- **The docs:** as section 10 lists.
