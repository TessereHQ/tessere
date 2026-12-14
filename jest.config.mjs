import { createDefaultEsmPreset } from 'ts-jest';

/** @type {import('jest').Config} */
export default {
  // The root tsconfig.json is a solution file with no compiler options, so use the shared base.
  ...createDefaultEsmPreset({ tsconfig: '<rootDir>/tsconfig.base.json' }),
  testEnvironment: 'node',
  roots: ['<rootDir>/packages'],
  // From the root, so that a repository in a folder named src has the same tests: those of packages/qa/systems, which
  // need real systems, never run here (NFR-024).
  testMatch: ['<rootDir>/packages/**/src/**/*.test.ts'],
  passWithNoTests: true,
  // A process that runs tests keeps memory from each test file it has run, so its heap grows with every file: in
  // one process, as Jest runs them on a machine with two cores, the tests fill a 2 GB heap about halfway through.
  // With a limit, Jest runs tests in workers even when it has only one, and restarts a worker whose heap is over the
  // limit after a test file.
  workerIdleMemoryLimit: '1GB',
};
