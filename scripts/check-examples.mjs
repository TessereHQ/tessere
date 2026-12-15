/**
 * Validates the scripts of the examples, the docs and the agent skill's chapters against the
 * distributions they run on, and type-checks the examples in TypeScript.
 *
 * Usage:
 *   npm run lint [examples]
 *   node scripts/check-examples.mjs
 *
 * `npm run lint` runs this as its `examples` step, after the build; run directly, it needs the
 * packages built. It accepts no arguments. Each directory in `examples/` must hold its script at
 * `index.tess` or `src/index.tess`, or else be an example in TypeScript, which wires the components
 * up in code and has a `tsconfig.json`: it is type-checked with `tsc -p` against the built
 * packages' declarations, and any error fails the check. A directory whose name starts with a dot,
 * such as `.vscode` or `.claude`, is an editor's or another tool's, not an example, and is left
 * out. The docs' script is `docs/index.tess`. The script of a chapter of the agent skill, which
 * `tessere export skills` exports, is `skill/index.tess` in the chapter's package, or beside the skill's
 * base in `packages/distro`: the chapter's code is taken from it (see `check-skills.mjs`), so a
 * `skill/` folder must have one. A script runs on the distribution whose `services.yaml` is in its
 * example's directory, if there is one; on the CLI Distribution,
 * `packages/tessere-cli/services.yaml`, if its root block is `App`, a command-line app; and on the
 * Standard Distribution, `packages/tessere/services.yaml`, otherwise. Any diagnostic, a warning
 * included, fails the check. An example or a chapter with test files, `*.test.tess`, has them run
 * too, as `tessere test --path <example>` runs them, each against the script that holds the file it
 * tests, and any test that fails, or file that can't run, fails the check.
 *
 * This is what keeps the examples, the docs and the chapters in step with the code. The tests never
 * read them (NFR-018): they are documentation, which changes for its readers, so a test that relied
 * on one would change what it tests whenever the documentation did.
 */
import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Tokenizer, TokenType } from '@tessere/dsl';
import { Runtime, TEST_FILES } from '@tessere/runtime';
import { distribution as standard } from '@tessere/tessere';
import { distribution as cli } from '@tessere/tessere-cli';
import { passed, reportLines } from '@tessere/test';
import { packages, root, spawn } from './workspace.mjs';

// Keeps the system log out of the output.
const env = { LOG_LEVEL: 'fatal' };

// The name of a script's first block, its root block, read as the DSL tells
// a main file (DSL-072): the tokenizer skips spaces and comments, but not the
// ends of lines.
function rootBlockOf(script) {
  const tokenizer = new Tokenizer(readFileSync(script, 'utf8'));
  let token = tokenizer.peek();
  while (token.type === TokenType.NEW_LINE) {
    tokenizer.advance(token);
    token = tokenizer.peek();
  }
  return token.type === TokenType.IDENTIFIER ? token.value : undefined;
}

// The distribution that a script's root block calls for.
const distributionOf = (script) => (rootBlockOf(script) === 'App' ? cli : standard);

// Each script, with the distribution it runs on: one with the service
// definition of the example's own and the Standard Distribution's packages,
// the CLI Distribution for an app, or the Standard Distribution. And the
// directory of each example in TypeScript.
function examples() {
  const scripts = [{ dir: join(root, 'docs'), script: join(root, 'docs/index.tess'), distribution: standard }];
  const typescript = [];
  const folder = join(root, 'examples');
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    // A tool's directory, such as .vscode, isn't an example.
    if (!entry.isDirectory() || entry.name.startsWith('.')) {
      continue;
    }
    const dir = join(folder, entry.name);
    const script = ['index.tess', 'src/index.tess'].map((path) => join(dir, path)).find((path) => existsSync(path));
    if (script === undefined) {
      if (existsSync(join(dir, 'tsconfig.json'))) {
        typescript.push(dir);
        continue;
      }
      console.error(
        `examples/${entry.name} has no script: put it at index.tess or src/index.tess, or give an example in TypeScript a tsconfig.json.`,
      );
      process.exit(1);
    }
    const own = join(dir, 'services.yaml');
    scripts.push({
      dir,
      script,
      distribution: existsSync(own)
        ? { ...standard, name: relative(root, dir), services: own }
        : distributionOf(script),
    });
  }
  // The agent skill's chapters, each in its package, and the skill's base.
  for (const { path } of packages) {
    const dir = join(root, path, 'skill');
    if (!existsSync(dir)) {
      continue;
    }
    const script = join(dir, 'index.tess');
    if (!existsSync(script)) {
      console.error(
        `${path}/skill has no index.tess: a chapter's code is taken from that script, which is validated and tested here. Add it, with its tests in index.test.tess.`,
      );
      process.exit(1);
    }
    scripts.push({ dir, script, distribution: distributionOf(script) });
  }
  return { scripts, typescript };
}

// Whether a directory, outside node_modules, holds test files.
function hasTests(dir) {
  const exclude = (path) => path.split(/[\\/]/).includes('node_modules');
  return globSync(TEST_FILES, { cwd: dir, exclude }).length > 0;
}

let failed = 0;
let tested = 0;
const { scripts, typescript } = examples();
for (const { dir, script, distribution } of scripts) {
  const runtime = await Runtime.create(distribution, { env });
  const on =
    distribution === standard
      ? 'the Standard Distribution'
      : distribution === cli
        ? 'the CLI Distribution'
        : relative(root, distribution.services);
  try {
    const { diagnostics } = await runtime.validate(script);
    if (diagnostics.length > 0) {
      failed += 1;
      console.error(`${relative(root, script)}, on ${on}:`);
      for (const diagnostic of diagnostics) {
        console.error(`  ${String(diagnostic).replaceAll('\n', '\n  ')}`);
      }
      continue;
    }
    if (!hasTests(dir)) {
      continue;
    }
    // The tests of the example's directory, as tessere test --path runs them.
    tested += 1;
    const result = await runtime.test(dir);
    if (result.diagnostics.length > 0) {
      failed += 1;
      console.error(`The scripts of the tests in ${relative(root, dir)}, on ${on}:`);
      for (const diagnostic of result.diagnostics) {
        console.error(`  ${String(diagnostic).replaceAll('\n', '\n  ')}`);
      }
      continue;
    }
    if (!passed(result.files)) {
      failed += 1;
      console.error(`The tests in ${relative(root, dir)}, on ${on}:`);
      for (const line of reportLines(result.files, { relativeTo: root })) {
        console.error(`  ${line}`);
      }
    }
  } finally {
    await runtime.close();
  }
}

// An example in TypeScript calls the components' constructors, so a change
// to one of them shows here. tsc reports what is wrong itself.
for (const dir of typescript) {
  if (spawn('typescript/bin/tsc', ['-p', relative(root, dir)]) !== 0) {
    failed += 1;
    console.error(`${relative(root, dir)} does not type-check.`);
  }
}

const total = scripts.length + typescript.length;
if (failed > 0) {
  console.error(
    `${failed} of ${total} examples, docs and chapters are not valid, their tests fail, or they don't type-check.`,
  );
  process.exit(1);
}
const checks =
  typescript.length === 1
    ? 'the example in TypeScript type-checks'
    : `the ${typescript.length} examples in TypeScript type-check`;
process.stderr.write(
  `All ${scripts.length} scripts of the examples, the docs and the skill's chapters are valid, the tests of ${tested} of them pass, and ${checks}.\n`,
);
