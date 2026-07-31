#!/usr/bin/env node
/**
 * Aggregate every workspace's `coverage-summary.json` into one number.
 *
 * GitLab reads a coverage percentage off the job log with a regex, and a monorepo produces one report
 * per workspace — so without this the pipeline badge would show whichever workspace happened to print
 * last. Printing the weighted total keeps the badge honest.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const WORKSPACE_ROOTS = ['packages', 'services'];
const SUMMARY = join('coverage', 'coverage-summary.json');

/** Every `<root>/<workspace>/coverage/coverage-summary.json` that exists. */
async function findSummaries() {
  const found = [];
  for (const root of WORKSPACE_ROOTS) {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const path = join(root, entry.name, SUMMARY);
      try {
        await readFile(path);
        found.push({ name: `${root}/${entry.name}`, path });
      } catch {
        // No coverage for this workspace (e.g. the dashboard); skip it.
      }
    }
  }
  return found;
}

/** @typedef {{ total: number, covered: number }} Metric */

async function main() {
  /** @type {{ name: string, statements: Metric, branches: Metric, functions: Metric, lines: Metric }[]} */
  const reports = [];

  for (const { name, path } of await findSummaries()) {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    reports.push({ name, ...raw.total });
  }

  if (reports.length === 0) {
    console.error('no coverage summaries found — run `npm run test:cov` first');
    process.exit(1);
  }

  const sum = (key) =>
    reports.reduce(
      (acc, report) => ({
        total: acc.total + report[key].total,
        covered: acc.covered + report[key].covered,
      }),
      { total: 0, covered: 0 },
    );

  const pct = ({ total, covered }) => (total === 0 ? 100 : (100 * covered) / total);

  console.log('\nCoverage by workspace');
  console.log('─'.repeat(64));
  for (const report of reports.sort((a, b) => a.name.localeCompare(b.name))) {
    console.log(
      `  ${report.name.padEnd(34)} ${pct(report.statements).toFixed(1).padStart(6)}%  ` +
        `(${String(report.statements.covered)}/${String(report.statements.total)} statements)`,
    );
  }
  console.log('─'.repeat(64));

  const statements = sum('statements');
  const branches = sum('branches');
  const functions = sum('functions');
  const lines = sum('lines');

  // The line GitLab's `coverage:` regex reads.
  console.log(
    `Statements   : ${pct(statements).toFixed(2)}% ( ${statements.covered}/${statements.total} )`,
  );
  console.log(
    `Branches     : ${pct(branches).toFixed(2)}% ( ${branches.covered}/${branches.total} )`,
  );
  console.log(
    `Functions    : ${pct(functions).toFixed(2)}% ( ${functions.covered}/${functions.total} )`,
  );
  console.log(`Lines        : ${pct(lines).toFixed(2)}% ( ${lines.covered}/${lines.total} )`);
}

await main();
