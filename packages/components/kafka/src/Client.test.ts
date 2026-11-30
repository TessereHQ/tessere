import { describe, expect, it } from '@jest/globals';
import { loadClient, requireClient } from './Client';

describe('requireClient', () => {
  it('says how to install the client when it can not be loaded, and keeps why', () => {
    const cause = new Error('Could not locate the bindings file');
    let thrown: unknown;
    try {
      requireClient(() => {
        throw cause;
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(
      /^Kafka's client, @confluentinc\/kafka-javascript, can't be loaded: .* 'npm rebuild -g --allow-scripts=@confluentinc\/kafka-javascript @confluentinc\/kafka-javascript'/,
    );
    expect((thrown as Error).cause).toBe(cause);
  });

  it('gives the module it loads', () => {
    const module = { KafkaJS: {} };
    expect(requireClient(() => module)).toBe(module);
  });
});

describe('loadClient', () => {
  it("loads Confluent's client, with librdkafka, once", () => {
    const client = loadClient();
    expect(client.librdkafkaVersion).toMatch(/^2\./);
    expect(typeof client.Producer).toBe('function');
    expect(typeof client.KafkaJS.Kafka).toBe('function');
    expect(loadClient()).toBe(client);
  });
});
