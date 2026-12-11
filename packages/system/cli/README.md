# @tessere/cli

Build a command-line tool by describing it. You list your commands and their arguments and options, and `@tessere/cli` reads the command line, checks it and writes the help for you. Your code decides what each command does.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices, where it powers the `tessere` command. The only other Tessere package it needs is [`@tessere/console`](../console), for its output, so you can use it for any command-line tool.

## Installation

> **Tessere is currently in BETA release. Any release may include breaking changes.**

```bash
npm install @tessere/cli @tessere/console
```

Requires Node.js 24 or later.

## Quick start

This is a complete tool with one command, `greet`:

```ts
import { Interpreter, ParameterType } from '@tessere/cli';
import type { ICommand, Parameters, Program } from '@tessere/cli';
import Console from '@tessere/console';

// 1. Describe your tool.
const program: Program = {
  title: 'Greeter',
  version: '1.0.0',
  name: 'greeter',
  options: [
    {
      name: 'quiet',
      description: 'Only show errors',
      type: ParameterType.SWITCH,
      directives: ['-q', '--quiet'],
      example: '--quiet',
      default: false,
    },
  ],
  commands: [
    {
      name: 'greet',
      description: 'Say hello to someone',
      arguments: [
        {
          name: 'who',
          description: 'Who to greet',
          type: ParameterType.VALUE,
          directives: ['-w', '--who'],
          example: '--who Sam',
        },
      ],
      options: [
        {
          name: 'tone',
          description: 'How to say it',
          type: ParameterType.ENUM,
          directives: ['-t', '--tone'],
          example: '--tone formal',
          values: ['friendly', 'formal'],
          default: 'friendly',
        },
      ],
    },
  ],
};

// 2. Write the code for each command.
class GreetCommand implements ICommand {
  constructor(private readonly output: Console) {}

  run({ who, tone }: Parameters): Promise<void> {
    const greeting = tone === 'formal' ? 'Good day' : 'Hi';
    this.output.write(`${greeting}, ${String(who)}!`);
    return Promise.resolve();
  }
}

// 3. Read the command line and run the right command.
async function main(): Promise<number> {
  const interpreter = new Interpreter(program);

  // With no arguments, this shows the help and returns false.
  if (!interpreter.init()) return 0;

  const command = interpreter.getCommand();
  if (command === null) {
    interpreter.displayHelp(process.argv[2]);
    return 1;
  }

  const options = interpreter.getGlobalOptions();
  const parameters = interpreter.getParameters(command);
  if (options === null || parameters === null) {
    interpreter.displayCommandHelp(command);
    return 1;
  }

  const output = new Console(options.quiet === true);
  interpreter.setConsole(output);

  const commands: Record<string, ICommand> = {
    greet: new GreetCommand(output),
  };
  await commands[command.name]?.run(parameters);
  return 0;
}

process.exitCode = await main();
```

Here is what the people using your tool get:

```console
$ greeter greet --who Sam
Hi, Sam!

$ greeter greet --who Sam --tone formal
Good day, Sam!

$ greeter
Greeter version 1.0.0

Usage:
  greeter <command> [arguments] [options]

Available commands:
  greet                          Say hello to someone

Global options:
  -q, --quiet                    Only show errors
```

## Describing your tool

A `Program` has a `title`, a `version`, the `name` people type to run it, a list of `commands`, and `options` that work with every command.

Each command has a `name` and a `description`, and can have:

- **`arguments`**, which people must always provide.
- **`options`**, which they can leave out. Each option needs a `default`.

Arguments and options are defined the same way:

| Field         | What it is                                                   |
| ------------- | ------------------------------------------------------------ |
| `name`        | The key your command reads the value from                    |
| `description` | Shown in the help                                            |
| `type`        | `VALUE`, `SWITCH` or `ENUM`, from `ParameterType`            |
| `directives`  | The flags that set it, such as `['-w', '--who']`             |
| `example`     | Shown as an example of how to use the command, for arguments |
| `values`      | The allowed values, for `ENUM` only                          |
| `default`     | The value when the option is left out, for options only      |

The three types:

| Type     | Written as      | Your command gets                                                 |
| -------- | --------------- | ----------------------------------------------------------------- |
| `VALUE`  | `--who Sam`     | The text that follows the flag                                    |
| `SWITCH` | `--quiet`       | `true`, or the default when it's left out                         |
| `ENUM`   | `--tone formal` | The text that follows the flag, which must be one of the `values` |

## Good to know

- **The command comes first.** `greeter greet --quiet` works, but `greeter --quiet greet` is an unknown command.
- **Everything is a flag.** There are no positional values, so it's `greeter greet --who Sam`, not `greeter greet Sam`.
- **Values are text.** `--port 3000` gives your command the string `'3000'`, so convert it if you need a number. A `default` is passed along exactly as you wrote it, so `default: 8080` stays a number.
- **A `VALUE` can't start with `-`,** because that looks like another flag. Negative numbers can't be passed this way, and an empty value isn't accepted either.
- **A flag can only be used once** per command line.
- **Command names ignore case, flags don't.** `GREET` finds `greet`, but `--WHO` isn't `--who`.
- **`--help` isn't built in.** Running your tool with no arguments shows the help. If you'd like a `--help` flag, add it as an option and call `displayHelp()` yourself.

## Reading the command line

`Interpreter` reads `process.argv` unless you pass your own arguments, which is handy in tests:

```ts
const forTest = new Interpreter(program, ['greet', '--who', 'Sam']);
```

| Method                        | What it does                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------- |
| `init()`                      | Shows the help and returns `false` if there are no arguments, otherwise returns `true`             |
| `getCommand()`                | Returns the command that was asked for, or `null`                                                  |
| `getParameters(command)`      | Returns that command's arguments and options by `name`, or `null` if something is missing or wrong |
| `getGlobalOptions()`          | Returns the options that work with every command, or `null` if something is wrong                  |
| `displayHelp(unknown?)`       | Shows the help. Pass the name that wasn't recognized to report it as an unknown command            |
| `displayCommandHelp(command)` | Reports missing or invalid arguments, and shows how to use the command                             |
| `getBanner()`                 | Returns the title and version line                                                                 |
| `setConsole(console)`         | Changes where output goes, such as to a quiet console once you've read the options                 |
| `getConsole()`                | Returns the current console                                                                        |

`Interpreter` doesn't run your commands or end the process. Your code decides that, as in the quick start, including setting a non-zero `process.exitCode` when something goes wrong.

## Output

Output goes through [`@tessere/console`](../console), and keeps your tool easy to use in scripts:

- **Help that was asked for** goes to stdout.
- **Mistakes** go to stderr: an unknown command or invalid arguments, along with the usage shown after them.

To control how it looks, pass your own console, with or without your arguments:

```ts
const plain = new Interpreter(program, new Console(false, false));
```

## License

[Apache-2.0](LICENSE)
