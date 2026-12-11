import type { Config } from '.';
import { isToolProvider } from './Connector';
import type { IConnector } from './Connector';

describe('IConnector', () => {
  type Greeting = { name: string };
  type Reply = { text: string };

  // A connector type with a request and a response of its own (CORE-007).
  class Greeter implements IConnector<Greeting, Reply> {
    getId(): string {
      return 'greeter';
    }
    getDescription(): string | undefined {
      return undefined;
    }
    getType(): string {
      return 'Greeter';
    }
    getConfig(): Config {
      return {};
    }
    do(request: Greeting): Promise<Reply> {
      return Promise.resolve({ text: `Hello, ${request.name}` });
    }
  }

  it('keeps the request and response of a connector type', async () => {
    const greeter: IConnector<Greeting, Reply> = new Greeter();
    const reply: Reply = await greeter.do({ name: 'Ada' });
    expect(reply.text).toBe('Hello, Ada');
  });

  it('is an IConnector of unknown request and response to code that calls any connector', async () => {
    const connector: IConnector = new Greeter();
    await expect(connector.do({ name: 'Ada' })).resolves.toEqual({ text: 'Hello, Ada' });
  });
});

describe('isToolProvider', () => {
  it('accepts an object with listTools and callTool', () => {
    const provider = { listTools: () => Promise.resolve([]), callTool: () => Promise.resolve({}) };
    expect(isToolProvider(provider)).toBe(true);
  });

  it('accepts an instance whose methods come from its class', () => {
    class Provider {
      listTools(): Promise<never[]> {
        return Promise.resolve([]);
      }
      callTool(): Promise<object> {
        return Promise.resolve({});
      }
    }
    expect(isToolProvider(new Provider())).toBe(true);
  });

  const nothing = (): undefined => undefined;

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'tools'],
    ['an object without callTool', { listTools: nothing }],
    ['an object whose callTool is not a function', { listTools: nothing, callTool: 'no' }],
  ])('rejects %s', (_, value) => {
    expect(isToolProvider(value)).toBe(false);
  });
});
