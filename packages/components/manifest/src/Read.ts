import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import type { Manifest } from './Manifest';

// The folder of a package. Packages need not export their package.json, so it
// is found by walking up from the package's entry point.
function packageRoot(entry: string, name: string): string {
  let folder = dirname(entry);
  for (;;) {
    const file = join(folder, 'package.json');
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
        name?: string;
      };
      if (parsed.name === name) {
        return folder;
      }
    }
    const parent = dirname(folder);
    if (parent === folder) {
      throw new Error(`Cannot find the package.json of '${name}'`);
    }
    folder = parent;
  }
}

/**
 * Reads the component manifest of an installed package: the YAML file its
 * `package.json` names under `tessere.manifest` (CORE-016). The package's code
 * is not loaded (CORE-017).
 *
 * @param name The package name, such as `@tessere/listener-http`.
 * @param from A file the package is found from, as Node.js finds packages for
 *   a file there, such as a distribution's `services.yaml`.
 * @throws Error if the package cannot be found or has no component manifest.
 */
export async function readManifest(name: string, from: string): Promise<Manifest> {
  const root = packageRoot(createRequire(from).resolve(name), name);
  const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
    tessere?: { manifest?: string };
  };
  const path = packageJson.tessere?.manifest;
  if (path === undefined) {
    throw new Error(`The package '${name}' has no component manifest`);
  }
  return parse(await readFile(join(root, path), 'utf8')) as Manifest;
}
