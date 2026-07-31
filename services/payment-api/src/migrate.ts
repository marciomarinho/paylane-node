/** Standalone migration runner: `npm run migrate -w @paylane/ledger`. */
import { join } from 'node:path';
import { migrate } from '@paylane/platform';
import { loadConfig } from './config';

const config = loadConfig();

void migrate({
  connectionString: config.databaseUrl,
  directory: join(__dirname, '..', 'migrations'),
}).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
