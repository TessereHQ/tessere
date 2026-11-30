// The one place @tessere/kafka loads Confluent's client: when a listener
// starts or a connector connects, never when a package is imported. The
// client is native code, and an optional dependency: where it couldn't be
// installed, a distribution that wires the Kafka components still runs, and
// only a script that uses them fails, with this module's error.
import { createRequire } from 'node:module';
import type * as Confluent from '@confluentinc/kafka-javascript';

export type ClientModule = typeof Confluent;

const require = createRequire(import.meta.url);
let loaded: ClientModule | undefined;

/**
 * Requires the client's module.
 *
 * @param load Requires it; the client's own module by default.
 * @throws Error saying how to install the client, if it can't be loaded.
 */
export function requireClient(load: () => unknown = () => require('@confluentinc/kafka-javascript')): ClientModule {
  try {
    return load() as ClientModule;
  } catch (error) {
    throw new Error(
      "Kafka's client, @confluentinc/kafka-javascript, can't be loaded: it isn't installed, or its native binary is " +
        "missing, as when npm didn't run its install script, which downloads the binary. Run the script, where it " +
        "can reach GitHub: for the tessere command, 'npm rebuild -g --allow-scripts=@confluentinc/kafka-javascript " +
        "@confluentinc/kafka-javascript'; in a project, 'npm install-scripts approve @confluentinc/kafka-javascript', " +
        "then 'npm rebuild @confluentinc/kafka-javascript'. The README of @tessere/kafka says more",
      { cause: error },
    );
  }
}

/** The client's module, required once. */
export function loadClient(): ClientModule {
  loaded ??= requireClient();
  return loaded;
}
