/** Unit tests: domain + service layer, no Docker, no database. */
/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testRegex: 'src/.*\\.spec\\.ts$',
  moduleNameMapper: {
    '^@paylane/platform$': '<rootDir>/../../packages/platform/src',
  },
  collectCoverageFrom: [
    'src/domain/**/*.ts',
    'src/idempotency/**/*.ts',
    'src/payments/payment.service.ts',
    'src/common/**/*.ts',
  ],
  coverageReporters: ['text-summary', 'lcov', 'cobertura', 'json-summary'],
  // JUnit for GitLab's test report, so a failure shows up on the merge request rather than only
  // in the job log.
  reporters: ['default', ['jest-junit', { outputDirectory: '<rootDir>', outputName: 'junit.xml' }]],
};
