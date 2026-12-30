/**
 * Builds the Docker image of a distribution from its npm package (RT-001, DIST-001).
 *
 * Usage:
 *   npm run image [<package>] [-- <docker build option> ...]
 *
 * Examples:
 *   npm run image
 *   npm run image -- --tag tessere-runtime:dev
 *   npm run image tessere -- --platform linux/amd64,linux/arm64 --push
 *   npm run image tessere-cli
 *
 * The package is the Standard Distribution, `@tessere/tessere`, unless another is named by its
 * folder, npm name or path, such as the CLI Distribution, `tessere-cli`, and must have a
 * `Dockerfile` in its folder. The script packs the
 * package and the workspace packages it depends on, at any depth, as `npm run pack` does, into the
 * `packages/` directory of a build context under `.tmp/`, then runs `docker build` with that
 * context, the package's Dockerfile, the major version of Node in `.nvmrc`, and the tags
 * `<image>:<version>` and `<image>:latest`, unless the options give a tag. The base image is the
 * latest release of that major version, pulled even when Docker has an older one (`--pull`), so that
 * the image has its fixes (RT-009): only `package-lock.json` depends on the minor version that
 * `.nvmrc` pins, and the image doesn't use it. The image is named as GitHub's container
 * registry names one for the package's repository: `ghcr.io/<owner>/<name without scope>`, such as
 * `ghcr.io/tesserehq/tessere` for `@tessere/tessere`, the image `docker/tessere` runs by default. A
 * package whose repository isn't on GitHub gets its name without `@`, such as `acme/tessere`. The
 * image is labelled with the package's name, version and repository, which links it to the
 * repository on GitHub.
 * Options for `docker build` go after the package, starting with the first that starts with `-`.
 * The context is removed afterwards. It needs Docker with BuildKit, and network access for the
 * base image and the npm registry. Run it through npm, which `npm run pack` needs.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fail, packages, parseArgs, root } from './workspace.mjs';

const args = process.argv.slice(2);
const optionIndex = args.findIndex((arg) => arg.startsWith('-'));
const { selected, rest } = parseArgs(optionIndex === -1 ? args : args.slice(0, optionIndex));
const options = optionIndex === -1 ? [] : args.slice(optionIndex);
if (rest.length > 0) {
  fail(`Unknown packages: ${rest.join(', ')}.`);
}
if (selected.length > 1) {
  fail('Name one distribution.');
}
const distribution = selected[0] ?? packages.find(({ name }) => name === '@tessere/tessere');

const dockerfile = join(root, distribution.path, 'Dockerfile');
if (!existsSync(dockerfile)) {
  fail(`${distribution.name} has no Dockerfile, so it has no image.`);
}

function metadataOf(pkg) {
  return JSON.parse(readFileSync(join(root, pkg.path, 'package.json'), 'utf8'));
}

// The distribution and the workspace packages it depends on, at any depth: what goes into the
// image from this repository rather than from the registry.
function closureOf(pkg) {
  const found = new Map();
  const visit = (current) => {
    if (found.has(current.name)) {
      return;
    }
    found.set(current.name, current);
    for (const name of Object.keys(metadataOf(current).dependencies ?? {})) {
      const dependency = packages.find((each) => each.name === name);
      if (dependency) {
        visit(dependency);
      }
    }
  };
  visit(pkg);
  return [...found.values()];
}

// Runs a command with its output shown, and gives its exit status.
function execute(command, commandArgs) {
  const { status, error } = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit' });
  if (error?.code === 'ENOENT') {
    fail(`${command} isn't installed, or isn't on the PATH.`);
  }
  return status ?? 1;
}

const metadata = metadataOf(distribution);
const { name, version } = metadata;
// The major version alone, whose base image is that of its latest release (RT-009).
const nodeVersion = readFileSync(join(root, '.nvmrc'), 'utf8').trim().split('.')[0];
const tagged = options.some((option) => option === '-t' || option === '--tag' || option.startsWith('--tag='));
// The GitHub repository the package's package.json names, if it names one.
const repositoryUrl = typeof metadata.repository === 'string' ? metadata.repository : metadata.repository?.url;
const github = /github\.com[/:]([^/]+)\/([^/#]+?)(?:\.git)?(?:[/#]|$)/i.exec(repositoryUrl ?? '');
// The image's name: GitHub's container registry's for the package's repository, or else the
// package's name without @.
const repository = github
  ? `ghcr.io/${github[1].toLowerCase()}/${name.replace(/^@[^/]+\//, '')}`
  : name.replace(/^@/, '');
const tag = `${repository}:${version}`;

mkdirSync(join(root, '.tmp'), { recursive: true });
const context = mkdtempSync(join(root, '.tmp', 'image-'));
mkdirSync(join(context, 'packages'));
let status;
try {
  const closure = closureOf(distribution).map((pkg) => pkg.name);
  status = execute(process.execPath, [
    join(root, 'scripts/package.mjs'),
    'pack',
    ...closure,
    '--pack-destination',
    join(context, 'packages'),
  ]);
  if (status === 0) {
    status = execute('docker', [
      'build',
      '--pull',
      '--file',
      dockerfile,
      '--build-arg',
      `NODE_VERSION=${nodeVersion}`,
      '--label',
      `org.opencontainers.image.title=${name}`,
      '--label',
      `org.opencontainers.image.version=${version}`,
      ...(github ? ['--label', `org.opencontainers.image.source=https://github.com/${github[1]}/${github[2]}`] : []),
      ...(tagged ? [] : ['--tag', tag, '--tag', `${repository}:latest`]),
      ...options,
      context,
    ]);
  }
} finally {
  rmSync(context, { recursive: true, force: true });
}
if (status === 0 && !tagged) {
  process.stderr.write(`Built ${tag}, also tagged ${repository}:latest.\n`);
}
process.exitCode = status;
