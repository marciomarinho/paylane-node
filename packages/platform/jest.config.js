/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testRegex: 'src/.*\\.spec\\.ts$',
  // Unit coverage is measured over the platform's pure logic. `database.service`, the migrator and
  // the tracing bootstrap are exercised by the services' Testcontainers suites, where a real Postgres
  // and a real Nest lifecycle exist — measuring them here would report a number no unit test earns.
  collectCoverageFrom: [
    'src/money.ts',
    'src/config/**/*.ts',
    'src/db/postgres-errors.ts',
    'src/db/transaction-runner.ts',
    'src/db/transactional.decorator.ts',
    'src/errors/**/*.ts',
    'src/events/event-bus.service.ts',
  ],
  coverageReporters: ['text-summary', 'lcov', 'cobertura', 'json-summary'],
  // JUnit for GitLab's test report, so a failure shows up on the merge request rather than only
  // in the job log.
  reporters: ['default', ['jest-junit', { outputDirectory: '<rootDir>', outputName: 'junit.xml' }]],
};
