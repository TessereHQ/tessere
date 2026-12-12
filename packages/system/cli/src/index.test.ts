import { jest } from '@jest/globals';
import Console from '@tessere/console';

import { Interpreter, ParameterType, runProgram, standardOptions } from '.';
import type { Command, CommandLine, ICommand, Parameters, Program } from '.';

function requireCommand(interpreter: Interpreter): Command {
  const command = interpreter.getCommand();
  if (command === null) {
    throw new Error('Expected a command');
  }
  return command;
}

describe('cli', () => {
  let mockOutput: jest.Mock<(...args: unknown[]) => void>;
  let mockConsole: Console;

  beforeEach(() => {
    mockOutput = jest.fn<(...args: unknown[]) => void>();
    // Create a Console instance with a mocked write method
    mockConsole = new Console();
    mockConsole.write = mockOutput;
    mockConsole.writeLog = mockOutput;
    mockConsole.writeError = mockOutput;
  });

  // Helper to get all output as a single string
  const getOutput = (): string => mockOutput.mock.calls.map((call) => call[0]).join('\n');

  describe('ParameterType enum', () => {
    it('should define VALUE type for parameters that take a value', () => {
      expect(ParameterType.VALUE).toBe('value');
    });

    it('should define SWITCH type for boolean flags', () => {
      expect(ParameterType.SWITCH).toBe('switch');
    });

    it('should define ENUM type for parameters with predefined values', () => {
      expect(ParameterType.ENUM).toBe('enum');
    });

    it('should have exactly three parameter types', () => {
      const types = Object.values(ParameterType);
      expect(types).toHaveLength(3);
      expect(types).toContain('value');
      expect(types).toContain('switch');
      expect(types).toContain('enum');
    });
  });

  describe('Interpreter', () => {
    let testProgram: Program;

    beforeEach(() => {
      testProgram = {
        title: 'TestApp',
        version: '1.0.0',
        name: 'testapp',
        options: [
          {
            name: 'verbose',
            description: 'Enable verbose output',
            type: ParameterType.SWITCH,
            directives: ['-v', '--verbose'],
            example: '--verbose',
            default: false,
          },
          {
            name: 'config',
            description: 'Config file path',
            type: ParameterType.VALUE,
            directives: ['-c', '--config'],
            example: '--config ./config.yaml',
            default: './default.yaml',
          },
        ],
        commands: [
          {
            name: 'start',
            description: 'Start the server',
            arguments: [
              {
                name: 'source',
                description: 'Source file',
                type: ParameterType.VALUE,
                directives: ['-s', '--source'],
                example: '--source ./index.yaml',
              },
            ],
            options: [
              {
                name: 'port',
                description: 'Port number',
                type: ParameterType.VALUE,
                directives: ['-p', '--port'],
                example: '--port 3000',
                default: 8080,
              },
            ],
          },
          {
            name: 'test',
            description: 'Run tests',
          },
        ],
      };
    });

    describe('init()', () => {
      it('should return false and display help when no arguments provided', () => {
        const interpreter = new Interpreter(testProgram, [], mockConsole);
        const result = interpreter.init();

        expect(result).toBe(false);
        expect(mockOutput).toHaveBeenCalled();
        const output = getOutput();
        expect(output).toContain('TestApp');
        expect(output).toContain('1.0.0');
      });

      it('should return true when arguments are provided', () => {
        const interpreter = new Interpreter(testProgram, ['start'], mockConsole);
        const result = interpreter.init();

        expect(result).toBe(true);
        expect(mockOutput).not.toHaveBeenCalled();
      });
    });

    describe('getCommand()', () => {
      it('should return the matching command', () => {
        const interpreter = new Interpreter(testProgram, ['start', '-s', 'file.yaml']);
        const command = interpreter.getCommand();

        expect(command).not.toBeNull();
        expect(command?.name).toBe('start');
      });

      it('should match commands case-insensitively', () => {
        const interpreter = new Interpreter(testProgram, ['START']);
        const command = interpreter.getCommand();

        expect(command).not.toBeNull();
        expect(command?.name).toBe('start');
      });

      it('should return null for unknown command', () => {
        const interpreter = new Interpreter(testProgram, ['unknown']);
        const command = interpreter.getCommand();

        expect(command).toBeNull();
      });

      it('should return null when no arguments provided', () => {
        const interpreter = new Interpreter(testProgram, []);
        const command = interpreter.getCommand();

        expect(command).toBeNull();
      });

      it('should handle commands with whitespace', () => {
        const interpreter = new Interpreter(testProgram, [' start ']);
        const command = interpreter.getCommand();

        expect(command).not.toBeNull();
        expect(command?.name).toBe('start');
      });
    });

    describe('getBanner()', () => {
      it('should return formatted banner string', () => {
        const interpreter = new Interpreter(testProgram, []);
        const banner = interpreter.getBanner();

        expect(banner).toContain('TestApp');
        expect(banner).toContain('1.0.0');
      });
    });

    describe('displayHelp()', () => {
      it('should display general help with all commands', () => {
        const interpreter = new Interpreter(testProgram, [], mockConsole);
        interpreter.displayHelp();

        const output = getOutput();
        expect(output).toContain('TestApp');
        expect(output).toContain('Usage:');
        expect(output).toContain('Available commands:');
        expect(output).toContain('start');
        expect(output).toContain('test');
        expect(output).toContain('Start the server');
        expect(output).toContain('Run tests');
      });

      it('should display error message for unknown command', () => {
        const interpreter = new Interpreter(testProgram, [], mockConsole);
        interpreter.displayHelp('invalid');

        const output = getOutput();
        expect(output).toContain("Unknown command: 'invalid'");
      });

      it('should display global options', () => {
        const interpreter = new Interpreter(testProgram, [], mockConsole);
        interpreter.displayHelp();

        const output = getOutput();
        expect(output).toContain('Global options:');
        expect(output).toContain('--verbose');
        expect(output).toContain('--config');
      });
    });

    describe('output streams', () => {
      let results: jest.Mock<(...args: unknown[]) => void>;
      let logs: jest.Mock<(...args: unknown[]) => void>;
      let errors: jest.Mock<(...args: unknown[]) => void>;
      let streams: Console;

      beforeEach(() => {
        results = jest.fn<(...args: unknown[]) => void>();
        logs = jest.fn<(...args: unknown[]) => void>();
        errors = jest.fn<(...args: unknown[]) => void>();
        streams = new Console();
        streams.write = results;
        streams.writeLog = logs;
        streams.writeError = errors;
      });

      it('should write help that was asked for as a result', () => {
        new Interpreter(testProgram, [], streams).displayHelp();

        expect(results).toHaveBeenCalled();
        expect(logs).not.toHaveBeenCalled();
        expect(errors).not.toHaveBeenCalled();
      });

      it('should keep an unknown command out of the results', () => {
        new Interpreter(testProgram, [], streams).displayHelp('invalid');

        expect(results).not.toHaveBeenCalled();
        expect(logs).toHaveBeenCalled();
        expect(errors).toHaveBeenCalledTimes(1);
        expect(String(errors.mock.calls[0]?.[0])).toContain("Unknown command: 'invalid'");
      });

      it('should keep invalid arguments out of the results', () => {
        const interpreter = new Interpreter(testProgram, ['start'], streams);
        interpreter.displayCommandHelp(requireCommand(interpreter));

        expect(results).not.toHaveBeenCalled();
        expect(logs).toHaveBeenCalled();
        expect(errors).toHaveBeenCalledTimes(1);
        expect(String(errors.mock.calls[0]?.[0])).toContain('Missing or invalid arguments for command: start');
      });
    });

    describe('displayCommandHelp()', () => {
      it('should display command-specific help', () => {
        const interpreter = new Interpreter(testProgram, ['start'], mockConsole);
        const command = requireCommand(interpreter);
        interpreter.displayCommandHelp(command);

        const output = getOutput();
        expect(output).toContain('start');
        expect(output).toContain('Example:');
        expect(output).toContain('Arguments (required):');
        expect(output).toContain('--source');
        expect(output).toContain('Options:');
        expect(output).toContain('--port');
      });

      it('should display global options in command help', () => {
        const interpreter = new Interpreter(testProgram, ['start'], mockConsole);
        const command = requireCommand(interpreter);
        interpreter.displayCommandHelp(command);

        const output = getOutput();
        expect(output).toContain('Global options:');
        expect(output).toContain('--verbose');
      });

      it('should handle commands without arguments', () => {
        const interpreter = new Interpreter(testProgram, ['test'], mockConsole);
        const command = requireCommand(interpreter);
        interpreter.displayCommandHelp(command);

        const output = getOutput();
        expect(output).toContain('test');
        expect(output).not.toContain('Arguments (required):');
      });

      it('should display enum values when present', () => {
        const programWithEnum: Program = {
          ...testProgram,
          commands: [
            {
              name: 'deploy',
              description: 'Deploy application',
              arguments: [
                {
                  name: 'environment',
                  description: 'Target environment',
                  type: ParameterType.ENUM,
                  directives: ['-e', '--env'],
                  example: '--env production',
                  values: ['development', 'staging', 'production'],
                },
              ],
            },
          ],
        };

        const interpreter = new Interpreter(programWithEnum, ['deploy'], mockConsole);
        const command = requireCommand(interpreter);
        interpreter.displayCommandHelp(command);

        const output = getOutput();
        expect(output).toContain('Possible values: development, staging, production');
      });
    });

    describe('getParameters()', () => {
      describe('VALUE type parameters', () => {
        it('should parse required VALUE argument', () => {
          const interpreter = new Interpreter(testProgram, ['start', '--source', 'test.yaml']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).not.toBeNull();
          expect(params?.source).toBe('test.yaml');
        });

        it('should parse VALUE argument with short directive', () => {
          const interpreter = new Interpreter(testProgram, ['start', '-s', 'test.yaml']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).not.toBeNull();
          expect(params?.source).toBe('test.yaml');
        });

        it('should return null when required VALUE argument is missing', () => {
          const interpreter = new Interpreter(testProgram, ['start']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });

        it('should return null when VALUE argument has no value', () => {
          const interpreter = new Interpreter(testProgram, ['start', '--source']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });

        it('should return null when VALUE followed by another directive', () => {
          const interpreter = new Interpreter(testProgram, ['start', '--source', '--verbose']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });
      });

      describe('SWITCH type parameters', () => {
        it('should parse SWITCH option as true when present', () => {
          const interpreter = new Interpreter(testProgram, ['start', '--source', 'test.yaml', '--verbose']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);
          const globalOptions = interpreter.getGlobalOptions();

          expect(params).not.toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(globalOptions?.verbose).toBe(true);
        });

        it('should use default value when SWITCH option not present', () => {
          const interpreter = new Interpreter(testProgram, ['start', '--source', 'test.yaml']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);
          const globalOptions = interpreter.getGlobalOptions();

          expect(params).not.toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(globalOptions?.verbose).toBe(false);
        });

        it('should parse SWITCH with short directive', () => {
          const interpreter = new Interpreter(testProgram, ['start', '-s', 'test.yaml', '-v']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);
          const globalOptions = interpreter.getGlobalOptions();

          expect(params).not.toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(globalOptions?.verbose).toBe(true);
        });
      });

      describe('ENUM type parameters', () => {
        let programWithEnum: Program;

        beforeEach(() => {
          programWithEnum = {
            ...testProgram,
            commands: [
              {
                name: 'deploy',
                description: 'Deploy application',
                arguments: [
                  {
                    name: 'environment',
                    description: 'Target environment',
                    type: ParameterType.ENUM,
                    directives: ['-e', '--env'],
                    example: '--env production',
                    values: ['development', 'staging', 'production'],
                  },
                ],
              },
            ],
          };
        });

        it('should parse valid ENUM value', () => {
          const interpreter = new Interpreter(programWithEnum, ['deploy', '--env', 'production']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).not.toBeNull();
          expect(params?.environment).toBe('production');
        });

        it('should return null for invalid ENUM value', () => {
          const interpreter = new Interpreter(programWithEnum, ['deploy', '--env', 'invalid']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });

        it('should return null when ENUM has no value', () => {
          const interpreter = new Interpreter(programWithEnum, ['deploy', '--env']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });

        it('should handle all valid ENUM values', () => {
          const values = ['development', 'staging', 'production'];

          values.forEach((value) => {
            const interpreter = new Interpreter(programWithEnum, ['deploy', '--env', value]);
            const command = requireCommand(interpreter);
            const params = interpreter.getParameters(command);

            expect(params).not.toBeNull();
            expect(params?.environment).toBe(value);
          });
        });

        it('should return null when ENUM has no valid values defined', () => {
          const programWithEmptyEnum: Program = {
            ...testProgram,
            commands: [
              {
                name: 'deploy',
                description: 'Deploy application',
                arguments: [
                  {
                    name: 'environment',
                    description: 'Target environment',
                    type: ParameterType.ENUM,
                    directives: ['-e', '--env'],
                    example: '--env production',
                    values: [], // Empty values array
                  },
                ],
              },
            ],
          };

          const interpreter = new Interpreter(programWithEmptyEnum, ['deploy', '--env', 'production']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });

        it('should return null when ENUM values is undefined', () => {
          const programWithUndefinedEnum: Program = {
            ...testProgram,
            commands: [
              {
                name: 'deploy',
                description: 'Deploy application',
                arguments: [
                  {
                    name: 'environment',
                    description: 'Target environment',
                    type: ParameterType.ENUM,
                    directives: ['-e', '--env'],
                    example: '--env production',
                    // values is undefined
                  },
                ],
              },
            ],
          };

          const interpreter = new Interpreter(programWithUndefinedEnum, ['deploy', '--env', 'production']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });
      });

      describe('Options and defaults', () => {
        it('should use default value for missing option', () => {
          const interpreter = new Interpreter(testProgram, ['start', '--source', 'test.yaml']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);
          const globalOptions = interpreter.getGlobalOptions();

          expect(params).not.toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(globalOptions?.verbose).toBe(false);
          expect(globalOptions?.config).toBe('./default.yaml');
        });

        it('should override default with provided value', () => {
          const interpreter = new Interpreter(testProgram, ['start', '--source', 'test.yaml', '--port', '3000']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).not.toBeNull();
          expect(params?.port).toBe('3000');
        });

        it('should parse both global and command options', () => {
          const interpreter = new Interpreter(testProgram, [
            'start',
            '--source',
            'test.yaml',
            '--config',
            'custom.yaml',
            '--port',
            '9000',
          ]);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);
          const globalOptions = interpreter.getGlobalOptions();

          expect(params).not.toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(globalOptions?.config).toBe('custom.yaml');
          expect(params?.port).toBe('9000');
        });
      });

      describe('Edge cases and error handling', () => {
        it('should return null when directive is specified multiple times', () => {
          const interpreter = new Interpreter(testProgram, [
            'start',
            '--source',
            'test1.yaml',
            '--source',
            'test2.yaml',
          ]);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });

        it('should handle mixed short and long directives', () => {
          const interpreter = new Interpreter(testProgram, ['start', '-s', 'test.yaml', '--port', '3000', '-v']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);
          const globalOptions = interpreter.getGlobalOptions();

          expect(params).not.toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(params?.source).toBe('test.yaml');
          expect(params?.port).toBe('3000');
          expect(globalOptions?.verbose).toBe(true);
        });

        it('should handle arguments in any order', () => {
          const interpreter = new Interpreter(testProgram, [
            'start',
            '--verbose',
            '--source',
            'test.yaml',
            '--port',
            '3000',
          ]);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);
          const globalOptions = interpreter.getGlobalOptions();

          expect(params).not.toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(params?.source).toBe('test.yaml');
          expect(params?.port).toBe('3000');
          expect(globalOptions?.verbose).toBe(true);
        });

        it('should handle values with special characters', () => {
          const interpreter = new Interpreter(testProgram, ['start', '--source', './path/to/file-name_123.yaml']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).not.toBeNull();
          expect(params?.source).toBe('./path/to/file-name_123.yaml');
        });

        it('should handle commands with no arguments or options', () => {
          const interpreter = new Interpreter(testProgram, ['test']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);
          const globalOptions = interpreter.getGlobalOptions();

          expect(params).not.toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(globalOptions?.verbose).toBe(false); // Global option default
          expect(globalOptions?.config).toBe('./default.yaml'); // Global option default
        });

        it('should return null for empty string values', () => {
          const interpreter = new Interpreter(testProgram, ['start', '--source', '', '--port', '3000']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });
      });

      describe('Complex scenarios', () => {
        it('should parse all parameter types together', () => {
          const complexProgram: Program = {
            title: 'ComplexApp',
            version: '2.0.0',
            name: 'complexapp',
            options: [
              {
                name: 'debug',
                description: 'Debug mode',
                type: ParameterType.SWITCH,
                directives: ['-d', '--debug'],
                example: '--debug',
                default: false,
              },
            ],
            commands: [
              {
                name: 'run',
                description: 'Run the app',
                arguments: [
                  {
                    name: 'file',
                    description: 'Input file',
                    type: ParameterType.VALUE,
                    directives: ['-f', '--file'],
                    example: '--file input.txt',
                  },
                  {
                    name: 'mode',
                    description: 'Run mode',
                    type: ParameterType.ENUM,
                    directives: ['-m', '--mode'],
                    example: '--mode fast',
                    values: ['fast', 'slow', 'medium'],
                  },
                ],
                options: [
                  {
                    name: 'watch',
                    description: 'Watch mode',
                    type: ParameterType.SWITCH,
                    directives: ['-w', '--watch'],
                    example: '--watch',
                    default: false,
                  },
                  {
                    name: 'output',
                    description: 'Output file',
                    type: ParameterType.VALUE,
                    directives: ['-o', '--output'],
                    example: '--output result.txt',
                    default: 'output.txt',
                  },
                ],
              },
            ],
          };

          const interpreter = new Interpreter(complexProgram, [
            'run',
            '--file',
            'input.txt',
            '--mode',
            'fast',
            '--watch',
            '--output',
            'custom.txt',
            '--debug',
          ]);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);
          const globalOptions = interpreter.getGlobalOptions();

          expect(params).not.toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(params?.file).toBe('input.txt');
          expect(params?.mode).toBe('fast');
          expect(params?.watch).toBe(true);
          expect(params?.output).toBe('custom.txt');
          expect(globalOptions?.debug).toBe(true);
        });
      });

      describe('Unknown parameter type', () => {
        it('should return null for unknown parameter type', () => {
          const programWithUnknownType: Program = {
            title: 'TestApp',
            version: '1.0.0',
            name: 'testapp',
            options: [],
            commands: [
              {
                name: 'broken',
                description: 'A command with unknown parameter type',
                arguments: [
                  {
                    name: 'arg',
                    description: 'An argument with unknown type',
                    type: 'unknown' as unknown as ParameterType,
                    directives: ['--arg'],
                    example: '--arg value',
                  },
                ],
              },
            ],
          };

          const interpreter = new Interpreter(programWithUnknownType, ['broken', '--arg', 'value']);
          const command = requireCommand(interpreter);
          const params = interpreter.getParameters(command);

          expect(params).toBeNull();
        });
      });

      describe('Global options without command', () => {
        it('should parse provided global options when no command is specified', () => {
          const interpreter = new Interpreter(testProgram, ['--verbose', '--config', 'custom.yaml']);

          const command = interpreter.getCommand();
          const globalOptions = interpreter.getGlobalOptions();

          expect(command).toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(globalOptions?.verbose).toBe(true);
          expect(globalOptions?.config).toBe('custom.yaml');
        });

        it('should return global defaults when no command and no options are specified', () => {
          const interpreter = new Interpreter(testProgram, []);

          const command = interpreter.getCommand();
          const globalOptions = interpreter.getGlobalOptions();

          expect(command).toBeNull();
          expect(globalOptions).not.toBeNull();
          expect(globalOptions?.verbose).toBe(false);
          expect(globalOptions?.config).toBe('./default.yaml');
        });
      });
    });
  });

  describe('ICommand interface', () => {
    it('should allow implementing the ICommand interface', async () => {
      class MockCommand implements ICommand {
        public lastParameters: Parameters | null = null;

        run(parameters: Parameters): Promise<string> {
          this.lastParameters = parameters;
          return Promise.resolve('success');
        }
      }

      const command = new MockCommand();
      const result = await command.run({ source: 'test.yaml', verbose: true });

      expect(result).toBe('success');
      expect(command.lastParameters).toEqual({
        source: 'test.yaml',
        verbose: true,
      });
    });

    it('should support async operations in ICommand implementations', async () => {
      class AsyncCommand implements ICommand {
        async run(parameters: Parameters): Promise<{ status: string; data: unknown }> {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { status: 'completed', data: parameters };
        }
      }

      const command = new AsyncCommand();
      const result = await command.run({ file: 'input.txt' });

      expect(result).toEqual({
        status: 'completed',
        data: { file: 'input.txt' },
      });
    });
  });

  describe('OutputFunction injection', () => {
    it('should use console.log by default when no output function provided', () => {
      const testProgram: Program = {
        title: 'Test',
        version: '1.0.0',
        name: 'test',
        options: [],
        commands: [],
      };

      // This should not throw - uses console.log by default
      const interpreter = new Interpreter(testProgram, []);
      expect(interpreter).toBeDefined();
    });

    it('should allow custom output function for capturing output', () => {
      const captured: string[] = [];
      const customConsole = new Console();
      customConsole.write = (...args: unknown[]) => {
        captured.push(String(args[0]));
      };

      const testProgram: Program = {
        title: 'CustomApp',
        version: '2.0.0',
        name: 'customapp',
        options: [],
        commands: [{ name: 'cmd', description: 'A command' }],
      };

      const interpreter = new Interpreter(testProgram, [], customConsole);
      interpreter.displayHelp();

      expect(captured.length).toBeGreaterThan(0);
      expect(captured.some((line) => line.includes('CustomApp'))).toBe(true);
      expect(captured.some((line) => line.includes('2.0.0'))).toBe(true);
    });
  });
});

describe('runProgram', () => {
  // A stream that keeps what is written to it.
  function recorder(): { write: (text: string) => void; text: () => string } {
    const chunks: string[] = [];
    return {
      write: (text: string) => {
        chunks.push(text);
      },
      text: () => chunks.join(''),
    };
  }

  const program: Program = {
    title: 'Tea shop support',
    version: '1.0.0',
    name: 'teashop',
    options: [
      ...standardOptions('the app'),
      {
        name: 'json',
        description: 'Print the result as JSON',
        type: ParameterType.SWITCH,
        directives: ['-j', '--json'],
        example: '--json',
        default: false,
      },
    ],
    commands: [
      {
        name: 'quote',
        description: 'What shipping a parcel costs',
        arguments: [
          {
            name: 'country',
            description: 'Where the parcel goes',
            type: ParameterType.ENUM,
            values: ['NL', 'DE'],
            directives: ['--country'],
            example: '--country NL',
          },
        ],
        options: [
          {
            name: 'weight',
            description: 'Kilograms',
            type: ParameterType.VALUE,
            directives: ['-w', '--weight'],
            example: '--weight 2.5',
            default: '1',
          },
        ],
      },
    ],
  };

  // Answers a line, and gives the exit code, what was written, and the lines the command ran.
  async function answer(
    args: readonly string[],
    run: (line: CommandLine) => Promise<number> = () => Promise.resolve(0),
  ): Promise<{ code: number; stdout: string; stderr: string; rejected: (string | null)[]; ran: CommandLine[] }> {
    const stdout = recorder();
    const stderr = recorder();
    const rejected: (string | null)[] = [];
    const ran: CommandLine[] = [];
    const code = await runProgram(
      program,
      args,
      (line) => {
        ran.push(line);
        return run(line);
      },
      {
        console: (globals) =>
          new Console(globals?.quiet === true, globals?.nocolor !== true, undefined, { stdout, stderr }),
        rejected: (command) => {
          rejected.push(command?.name ?? null);
        },
      },
    );
    return { code, stdout: stdout.text(), stderr: stderr.text(), rejected, ran };
  }

  it('gives the standard options, as the tessere command has them', () => {
    expect(standardOptions('the app').map(({ name, directives }) => [name, directives])).toEqual([
      ['quiet', ['-q', '--quiet']],
      ['nocolor', ['-c', '--nocolor']],
      ['version', ['-v', '--version']],
      ['help', ['-h', '--help']],
    ]);
    expect(standardOptions('the app')[2]?.description).toBe('Show the name and version of the app');
  });

  it('runs the command a line names, with its parameters and the global options', async () => {
    const { code, ran, stdout, stderr } = await answer(['quote', '--country', 'NL', '--json'], () =>
      Promise.resolve(7),
    );
    expect(code).toBe(7);
    expect(ran).toHaveLength(1);
    expect(ran[0]?.command.name).toBe('quote');
    expect(ran[0]?.parameters).toEqual({ country: 'NL', weight: '1' });
    expect(ran[0]?.globals).toEqual({ quiet: false, nocolor: false, version: false, help: false, json: true });
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  });

  it('writes the title and version with --version, and runs nothing', async () => {
    const { code, stdout, ran } = await answer(['quote', '--version']);
    expect(code).toBe(0);
    expect(stdout).toBe('Tea shop support 1.0.0\n');
    expect(ran).toEqual([]);
  });

  it('writes the help to stdout for a line without arguments, or with --help', async () => {
    for (const args of [[], ['--help'], ['quote', '-h']]) {
      const { code, stdout, stderr, ran, rejected } = await answer(args);
      expect(code).toBe(0);
      expect(stdout).toContain('Usage:\n  teashop <command> [arguments] [options]');
      expect(stdout).toContain('  -j, --json');
      expect(stderr).toBe('');
      expect(ran).toEqual([]);
      expect(rejected).toEqual([]);
    }
  });

  it('writes the help to stderr after a command it does not have, and gives 1', async () => {
    const { code, stdout, stderr, rejected } = await answer(['qoute']);
    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain("Unknown command: 'qoute'");
    expect(stderr).toContain('Available commands:');
    expect(rejected).toEqual([null]);
  });

  it("writes the command's help to stderr after arguments it can't read, and gives 1", async () => {
    const { code, stdout, stderr, rejected, ran } = await answer(['quote', '--country', 'UK']);
    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('Missing or invalid arguments for command: quote');
    expect(stderr).toContain('Example:\n  quote --country NL');
    expect(stderr).toContain('Possible values: NL, DE');
    expect(rejected).toEqual(['quote']);
    expect(ran).toEqual([]);
  });

  it('writes nothing but errors in quiet mode', async () => {
    const { code, stdout, stderr } = await answer(['qoute', '--quiet']);
    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe("Unknown command: 'qoute'\n\n");
  });

  it('writes the error of a command that throws, and gives 1', async () => {
    const { code, stderr } = await answer(['quote', '--country', 'DE'], () =>
      Promise.reject(new Error('The quote failed')),
    );
    expect(code).toBe(1);
    expect(stderr).toBe('The quote failed\n');
  });

  it("answers on the process's console by default", async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      expect(await runProgram(program, ['--version'], () => Promise.resolve(0))).toBe(0);
      expect(info).toHaveBeenCalledWith('Tea shop support 1.0.0');
    } finally {
      info.mockRestore();
    }
  });
});
