import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { completeManifest } from './Complete';
import type { Manifest } from './Manifest';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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

/** An installed package: its folder, and its `package.json`. */
export type PackageInfo = {
  /** The folder that holds its `package.json`. */
  directory: string;
  /** Its `package.json`, as data. */
  metadata: {
    name?: string;
    version?: string;
    /** Where its component manifest, and its chapter, are, relative to its folder (CORE-016). */
    tessere?: { manifest?: string; skill?: string };
    [key: string]: unknown;
  };
};

/**
 * Finds an installed package as Node.js finds it for a file in `from`'s
 * folder, and reads its `package.json`, without loading its code.
 *
 * @param name The package name, such as `@tessere/listener-http`.
 * @param from A file the package is found from, such as a distribution's
 *   `services.yaml` or `package.json`.
 * @throws Error if the package cannot be found.
 */
export async function readPackage(name: string, from: string): Promise<PackageInfo> {
  const directory = packageRoot(createRequire(from).resolve(name), name);
  const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as PackageInfo['metadata'];
  return { directory, metadata };
}

/**
 * Reads the component manifest of an installed package: the YAML file its
 * `package.json` names under `tessere.manifest` (CORE-016), completed with
 * the `Telemetry` of each type marked `span` (CORE-056, `completeManifest`).
 * The package's code is not loaded (CORE-017).
 *
 * @param name The package name, such as `@tessere/listener-http`.
 * @param from A file the package is found from, as Node.js finds packages for
 *   a file there, such as a distribution's `services.yaml`.
 * @throws Error if the package cannot be found or has no component manifest,
 *   or if its manifest declares what is Tessere's (CORE-056).
 */
export async function readManifest(name: string, from: string): Promise<Manifest> {
  const { directory, metadata } = await readPackage(name, from);
  const path = metadata.tessere?.manifest;
  if (path === undefined) {
    throw new Error(`The package '${name}' has no component manifest`);
  }
  return completeManifest(parse(await readFile(join(directory, path), 'utf8')) as Manifest, name);
}

/**
 * What a package tells a coding agent of itself, as the skill that a
 * distribution exports holds it: the Markdown file its `package.json` names
 * under `tessere.skill` (CORE-016).
 */
export type Chapter = {
  /** Its heading, such as `Workflows`. */
  title: string;
  /** When to open it, in one line. */
  description: string;
  /** The whole chapter, from its heading on, without its frontmatter. */
  text: string;
};

// The most characters of a chapter's description, which a skill gives for
// every chapter wherever it is used, whether the chapter is opened or not.
const DESCRIPTION_LENGTH = 300;

// Frontmatter, YAML between two lines of ---, and the text after it.
const FRONTMATTER = /^---[ \t]*\n([\s\S]*?\n)??---[ \t]*(?:\n|$)/;

// A chapter's description, from its frontmatter. A field that isn't known is
// ignored, so that a distribution can read the chapter of a newer component.
function descriptionOf(frontmatter: string): string {
  let fields: unknown;
  try {
    fields = parse(frontmatter);
  } catch (error) {
    throw new Error(`its frontmatter isn't valid YAML: ${messageOf(error)}`, { cause: error });
  }
  const { description } = (typeof fields === 'object' && fields !== null && !Array.isArray(fields) ? fields : {}) as {
    description?: unknown;
  };
  if (typeof description !== 'string' || description.trim() === '') {
    throw new Error('its frontmatter must give a description, which says when to open it');
  }
  const line = description.trim().replace(/\s+/g, ' ');
  if (line.length > DESCRIPTION_LENGTH) {
    throw new Error(`its description has ${line.length} characters, more than ${DESCRIPTION_LENGTH}`);
  }
  return line;
}

// The text of each heading of level 1, with the number of its line. A line
// of a code fence is none, such as a comment in a shell's commands.
function headingsOf(text: string): { title: string; line: number }[] {
  const headings: { title: string; line: number }[] = [];
  let fence: string | undefined;
  for (const [line, content] of text.split('\n').entries()) {
    const [, marker, info = ''] = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(content) ?? [];
    if (marker !== undefined) {
      if (fence === undefined) {
        fence = marker;
      } else if (marker.startsWith(fence) && info.trim() === '') {
        fence = undefined;
      }
    } else if (fence === undefined) {
      const title = /^#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(content)?.[1];
      if (title !== undefined && title !== '') {
        headings.push({ title, line });
      }
    }
  }
  return headings;
}

function parseChapter(source: string): Chapter {
  const content = source.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const frontmatter = FRONTMATTER.exec(content);
  if (frontmatter === null) {
    throw new Error('it must start with frontmatter, its description between two lines of ---');
  }
  const description = descriptionOf(frontmatter[1] ?? '');
  const text = `${content.slice(frontmatter[0].length).trim()}\n`;
  const [first, second] = headingsOf(text);
  if (first?.line !== 0) {
    throw new Error("it must give its title right after its frontmatter, as a heading, such as '# Workflows'");
  }
  if (second !== undefined) {
    throw new Error(`only its title may be a heading of level 1, not '# ${second.title}' too`);
  }
  return { title: first.title, description, text };
}

/**
 * Reads the chapter of a package: the Markdown file its `package.json` names
 * under `tessere.skill` (CORE-016). It takes the package itself rather than
 * its name, since a distribution's own package needs no entry point, which
 * `readPackage` finds a package by.
 *
 * @returns The chapter, or undefined if the package has none.
 * @throws Error if the chapter can't be read, or isn't written as one. The
 *   message names the package and the file.
 */
export async function readChapter({ directory, metadata }: PackageInfo): Promise<Chapter | undefined> {
  const path: unknown = metadata.tessere?.skill;
  if (path === undefined) {
    return undefined;
  }
  const name = metadata.name ?? directory;
  if (typeof path !== 'string' || path === '') {
    throw new Error(`The package.json of '${name}' must name a file under tessere.skill, not ${JSON.stringify(path)}`);
  }
  let source: string;
  try {
    source = await readFile(join(directory, path), 'utf8');
  } catch (error) {
    throw new Error(`Cannot read the chapter of '${name}', ${path}: ${messageOf(error)}`, { cause: error });
  }
  try {
    return parseChapter(source);
  } catch (error) {
    throw new Error(`The chapter of '${name}', ${path}, can't be used: ${messageOf(error)}`, { cause: error });
  }
}
