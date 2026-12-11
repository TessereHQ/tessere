# @tessere/console

Clean, colorful output for command-line tools. Mark up your text with simple tags, keep results apart from logs and errors, and let people silence the noise.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices, where [`@tessere/cli`](../cli) uses it for all of its output. It doesn't depend on the rest of Tessere, so you can use it in any command-line tool.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/console
```

Requires Node.js 24 or later.

## Quick start

```ts
import Console from '@tessere/console';

const output = new Console();

output.write('Run <command>npm install</command> to get started');
output.write('This is <highlight>important</highlight>!');
output.write('Status: <success>Complete</success>');
```

## Results, logs and errors

Pick the method by what you're writing. Results go to stdout, and everything else goes to stderr, so someone can pipe the output of your tool without logs mixing in.

```ts
output.write('{"status":"ok"}'); // the result of your command
output.writeLog('Validating 3 files...'); // what's happening along the way
output.writeError('<error>Could not read index.tess</error>'); // what went wrong
```

| Method                  | Use it for                      | Goes to | In quiet mode |
| ----------------------- | ------------------------------- | ------- | ------------- |
| `write(...values)`      | Results                         | stdout  | Silent        |
| `writeLog(...values)`   | Logs and progress               | stderr  | Silent        |
| `writeError(...values)` | Errors                          | stderr  | Still shown   |
| `dump(value)`           | Inspecting data while debugging | stdout  | Silent        |

So `mytool > result.json` captures only the results, while people still see your progress and errors in their terminal.

You can pass several values to `write`, `writeLog` and `writeError`, and they're printed one after the other. Tags are only applied to strings; anything else is printed as it is.

`dump` prints an object in full, however deeply nested it is:

```ts
output.dump({ user: { name: 'Sam', address: { city: { name: 'Sydney' } } } });
```

## Color tags

Wrap text in a tag to style it:

| Tag                           | Looks like                        |
| ----------------------------- | --------------------------------- |
| `<command>text</command>`     | Green text                        |
| `<highlight>text</highlight>` | Yellow text                       |
| `<muted>text</muted>`         | Gray text                         |
| `<success>text</success>`     | White text on a green background  |
| `<info>text</info>`           | White text on a blue background   |
| `<warning>text</warning>`     | Black text on a yellow background |
| `<error>text</error>`         | White text on a red background    |

A tag has to open and close on the same line, and tags can't be nested. A tag that isn't in the list is printed as it's written.

Color takes care of itself: when your output is redirected to a file or piped to another program, the tags are removed and the text stays. Each stream is handled separately, so redirecting results doesn't take the color out of the errors in your terminal.

## Quiet mode

Pass `true` as the first argument, for example when someone uses a `--quiet` flag. Only errors are still shown, so a failure is never silent.

```ts
const quiet = new Console(true);

quiet.write('This will not appear');
quiet.writeError('This will appear');
```

## Turning color off

Pass `false` as the second argument to always print plain text, for example in CI. The tags are removed and their text stays.

```ts
const plain = new Console(false, false);

plain.write('Run <command>npm test</command>'); // Run npm test
```

`dump` colors its output even when it's redirected, so use this if you're sending dumps to a file.

## Your own tags

Pass a map of tags as the third argument. Each tag is a function that styles a string, and the easiest way to write those is with [Chalk](https://www.npmjs.com/package/chalk).

Your map replaces the standard tags, so include any of those you still want:

```ts
import chalk from 'chalk';

const branded = new Console(false, true, {
  error: chalk.bgRed.whiteBright,
  brand: chalk.magenta.bold,
});

branded.write('Welcome to <brand>Acme</brand>');
```

Your tags work on stdout and stderr, and are removed in the same way on a stream that can't show color.

## License

[Apache-2.0](LICENSE)
