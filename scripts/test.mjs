/**
 * Builds packages, then runs their TypeScript tests with Jest, optionally measuring code coverage.
 *
 * Usage:
 *   npm test [<package> ...] [-- <jest-option> ...]
 *   npm run test:cov [<package> ...] [-- <jest-option> ...]
 *   npm run test:types [<package> ...]
 *
 * Package selectors may be folder names, npm names, or repository-relative paths. With no
 * selectors, Jest searches every package. Remaining arguments are passed to Jest.
 *
 * Examples:
 *   npm test
 *   npm test core workflow
 *   npm test core -- --watch
 *   npm run test:cov dsl
 *   npm run test:types core
 *   npm run test:cov -- --no-types
 *
 * Building first refreshes declarations imported across packages. Tests are type-checked without
 * emitting files before Jest runs, since Jest's transform only strips types. The tests of
 * `packages/qa/systems` are type-checked too, but don't run: `test-systems.mjs` runs them, against
 * real systems.
 *
 * `--types`, which `test:types` passes, stops after the type-check, without running Jest, and
 * `--no-types` skips the type-check. CI uses both to type-check the tests in its `packages` job,
 * which has time to spare, so that its `test` job, the slowest, only runs them. Neither option is
 * passed to Jest.
 *
 * With `--coverage`, which `test:cov` passes, coverage is collected from every source file of the
 * selected packages, so that a module without tests counts as uncovered rather than being left out.
 * Tests reach other packages through their `dist/`, so a package's coverage comes from its own
 * tests. The report for all selected packages goes to `reports/coverage/`, and a report for each
 * package to `reports/coverage/packages/<folder>/`, each as HTML (`index.html`), LCOV (`lcov.info`)
 * and JSON (`coverage-final.json`, `coverage-summary.json`). A summary per package is printed, and
 * the run fails if a package's tests cover less than the minimum below (NFR-016), or less than its
 * floor while it is exempt. When tests fail, Jest's failure summary is the last output: coverage
 * isn't reported, and the run exits with Jest's status.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import libCoverage from 'istanbul-lib-coverage';
import libReport from 'istanbul-lib-report';
import reports from 'istanbul-reports';
import ts from 'typescript';
import { build, packages, parseArgs, root, spawn } from './workspace.mjs';

const REPORTERS = ['html', 'lcovonly', 'json', 'json-summary'];
const METRICS = ['statements', 'branches', 'functions', 'lines'];
// The share of each package's code, in percent, that its tests must cover in every metric (NFR-016).
const MINIMUM = 80;
// Packages below the minimum for now, by folder, with the floor that each metric below it must not
// drop under. Raise a floor as tests are added, and remove the entry once the package reaches the
// minimum; `test:cov` says when.
const EXEMPTIONS = {
  // The extension's entry points, extension.ts and serve.ts, run only in VS Code, which Jest can't
  // load; the modules they use are tested.
  vscode: { statements: 69, branches: 61, functions: 69, lines: 69 },
};
const reportDir = join(root, 'reports', 'coverage');

const { selected, rest: args } = parseArgs();
const typesOnly = args.includes('--types');
const skipTypes = args.includes('--no-types');
const rest = args.filter((arg) => arg !== '--types' && arg !== '--no-types');
const roots = selected.flatMap((pkg) => ['--roots', resolve(root, pkg.path)]);

build(selected);
if (typesOnly || !skipTypes) {
  checkTypes();
}
if (typesOnly) {
  process.exit(0);
}
const coverage = rest.includes('--coverage');
const covered = selected.length ? selected : packages;
const coverageArgs = coverage
  ? [
      '--coverageDirectory',
      reportDir,
      ...covered.flatMap((pkg) => ['--collectCoverageFrom', `${pkg.path}/src/**/*.ts`]),
      '--collectCoverageFrom',
      '!**/*.test.ts',
      ...REPORTERS.flatMap((name) => ['--coverageReporters', name]),
    ]
  : [];
if (coverage) {
  rmSync(reportDir, { recursive: true, force: true });
}

// Jest needs VM modules to load ES modules. They are still experimental, so
// Node warns on every run; the warning is hidden, which hides other
// experimental-feature warnings too, since Node cannot single this one out.
const status = spawn(
  'jest/bin/jest.js',
  [...roots, ...rest, ...coverageArgs],
  ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning'],
);
// A failing run's coverage is incomplete, and its summary would push Jest's failures off the
// screen, so coverage is reported only when the tests pass.
if (status) {
  if (coverage) {
    console.error("Tests failed: see Jest's summary above. Coverage isn't reported for a failing run.");
  }
  process.exit(status);
}
const met = coverage && existsSync(join(reportDir, 'coverage-final.json')) ? reportPackages() : true;
process.exit(met ? 0 : 1);

// Type-checks the tests of the selected packages, or of all of them, without emitting them, and exits
// with the diagnostics when there are any.
function checkTypes() {
  const formatHost = {
    getCurrentDirectory: () => root,
    getCanonicalFileName: (file) => file,
    getNewLine: () => ts.sys.newLine,
  };
  const config = ts.getParsedCommandLineOfConfigFile(
    resolve(root, 'tsconfig.tests.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        console.error(ts.formatDiagnosticsWithColorAndContext([diagnostic], formatHost));
        process.exit(1);
      },
    },
  );
  const testRoots = selected.map((pkg) => resolve(root, pkg.path) + sep);
  const files = selected.length
    ? config.fileNames.filter((file) => testRoots.some((dir) => file.startsWith(dir)))
    : config.fileNames;
  const program = ts.createProgram(files, config.options);
  const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
  if (diagnostics.length) {
    console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, formatHost));
    process.exit(1);
  }
}

// Writes a report for each package from the coverage of all of them, prints a summary, and checks
// each package against the minimum. Returns whether every package meets it.
function reportPackages() {
  const all = libCoverage.createCoverageMap(JSON.parse(readFileSync(join(reportDir, 'coverage-final.json'), 'utf8')));
  const rows = [];
  for (const pkg of covered) {
    const dir = resolve(root, pkg.path) + sep;
    const files = all.files().filter((file) => file.startsWith(dir));
    if (!files.length) {
      continue;
    }
    const map = libCoverage.createCoverageMap({});
    for (const file of files) {
      map.addFileCoverage(all.fileCoverageFor(file));
    }
    const context = libReport.createContext({
      dir: join(reportDir, 'packages', basename(pkg.path)),
      coverageMap: map,
      defaultSummarizer: 'nested',
    });
    for (const name of REPORTERS) {
      reports.create(name).execute(context);
    }
    rows.push([basename(pkg.path), map.getCoverageSummary()]);
  }
  rows.push(['All packages', all.getCoverageSummary()]);

  const width = Math.max(...rows.map(([name]) => name.length));
  const line = (name, cells) =>
    [name.padEnd(width), ...cells.map((cell, i) => cell.padStart(Math.max(METRICS[i].length, 6)))].join('  ');
  console.info();
  console.info(
    line(
      'Coverage',
      METRICS.map((metric) => metric[0].toUpperCase() + metric.slice(1)),
    ),
  );
  for (const [name, summary] of rows) {
    console.info(
      line(
        name,
        METRICS.map((metric) => `${summary[metric].pct.toFixed(1)}%`),
      ),
    );
  }
  console.info();
  console.info(
    `Reports: ${relative(root, join(reportDir, 'index.html'))}, and per package in ${relative(root, join(reportDir, 'packages'))}/`,
  );

  const shortfalls = [];
  const exemptionsMet = [];
  for (const [name, summary] of rows.slice(0, -1)) {
    for (const metric of METRICS) {
      const required = EXEMPTIONS[name]?.[metric] ?? MINIMUM;
      if (summary[metric].pct < required) {
        shortfalls.push(`  ${name}: ${metric} ${summary[metric].pct.toFixed(1)}%, needs ${required}%`);
      }
    }
    if (name in EXEMPTIONS && METRICS.every((metric) => summary[metric].pct >= MINIMUM)) {
      exemptionsMet.push(name);
    }
  }
  for (const name of exemptionsMet) {
    console.info(`${name} now meets the ${MINIMUM}% minimum: remove its exemption in scripts/test.mjs.`);
  }
  if (shortfalls.length) {
    console.error(`\nCoverage is below the minimum (NFR-016):\n${shortfalls.join('\n')}`);
    if (rest.some((arg) => arg !== '--coverage' && !arg.startsWith('--maxWorkers='))) {
      console.error('Options that run only some tests lower the coverage measured.');
    }
  }
  return shortfalls.length === 0;
}
