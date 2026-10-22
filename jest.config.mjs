import { createDefaultEsmPreset } from 'ts-jest';

/** @type {import('jest').Config} */
export default {
  // The root tsconfig.json is a solution file with no compiler options, so use the shared base.
  ...createDefaultEsmPreset({ tsconfig: '<rootDir>/tsconfig.base.json' }),
  testEnvironment: 'node',
  roots: ['<rootDir>/packages'],
  testMatch: ['**/src/**/*.test.ts'],
  passWithNoTests: true,
  // Source imports use the emitted '.js' extension; map them back to the '.ts' files.
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
};
