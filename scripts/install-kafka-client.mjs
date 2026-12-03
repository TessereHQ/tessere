/**
 * Downloads the native binary of Kafka's client, `@confluentinc/kafka-javascript`, when it is missing.
 *
 * Usage:
 *   npm install                             # runs automatically through the root `prepare` script
 *   node scripts/install-kafka-client.mjs   # runs manually; accepts no arguments
 *
 * The client's own install script downloads the binary from GitHub, but npm runs it only when it
 * installs the client. An install that finds the client already there doesn't run it again, so a
 * binary that an earlier install left out, as one without scripts does, stays missing, and the tests
 * that run the client fail. This script loads the client and, when that fails, downloads the binary
 * as the client's install script does, so that `npm install` adds it, or replaces one that doesn't
 * load, as one for another version of Node. It never builds the binary from source, which the
 * client's script falls back to and which takes minutes. It does nothing unless the root
 * `package.json` allows the client's install script by name (`allowScripts`). If the download fails,
 * as without access to GitHub, it prints a warning and exits successfully so dependency installation
 * can continue.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLIENT = '@confluentinc/kafka-javascript';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Whether the client loads, which loads its binary, in a process of its own. */
function loads() {
  const { status } = spawnSync(process.execPath, ['-e', `require('${CLIENT}')`], {
    cwd: root,
    stdio: 'ignore',
    timeout: 60_000,
  });
  return status === 0;
}

/** The client's folder, or `undefined` if it isn't installed. */
function clientFolder() {
  try {
    return dirname(createRequire(join(root, 'package.json')).resolve(`${CLIENT}/package.json`));
  } catch {
    return undefined;
  }
}

const warning =
  `Could not download the native binary of Kafka's client, ${CLIENT}, so the tests that run it fail; ` +
  `run \`npm install\` again where GitHub can be reached, or \`npm rebuild ${CLIENT}\`.`;

try {
  const { allowScripts = {} } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const folder = clientFolder();
  if (folder !== undefined && allowScripts[CLIENT] === true && !loads()) {
    const preGyp = join(
      dirname(createRequire(join(folder, 'package.json')).resolve('@mapbox/node-pre-gyp/package.json')),
      'bin',
      'node-pre-gyp',
    );
    console.log(`Downloading the native binary of Kafka's client, ${CLIENT}.`);
    // `--update-binary` replaces a binary that is there but doesn't load. Errors only: at its default
    // level, node-pre-gyp also logs the proxy it uses, credentials included.
    const { status } = spawnSync(process.execPath, [preGyp, 'install', '--update-binary', '--loglevel=error'], {
      cwd: folder,
      stdio: 'inherit',
    });
    if (status !== 0) {
      console.warn(warning);
    } else if (!loads()) {
      console.warn(
        `Downloaded the native binary of Kafka's client, ${CLIENT}, but the client still can't be loaded, ` +
          `so the tests that run it fail; \`node -e "require('${CLIENT}')"\` says why.`,
      );
    }
  }
} catch (error) {
  console.warn(`${warning} ${error instanceof Error ? error.message : String(error)}`);
}
