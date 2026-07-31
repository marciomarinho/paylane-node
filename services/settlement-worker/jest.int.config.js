/**
 * Integration tests: real Postgres via Testcontainers. Kept in a separate project so `npm test`
 * stays runnable without a Docker daemon and CI can schedule the two independently.
 */
/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testRegex: 'test/.*\\.int-spec\\.ts$',
  testTimeout: 180_000,
  maxWorkers: 1,
  moduleNameMapper: {
    '^@paylane/platform$': '<rootDir>/../../packages/platform/src',
  },
};
