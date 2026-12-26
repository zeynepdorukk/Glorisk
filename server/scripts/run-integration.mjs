/**
 * Runs the Postgres integration suite with GLORISK_INTEGRATION_PG=1
 * set, portably across shells (npm scripts cannot set env inline on
 * Windows cmd). Exits with the vitest exit code.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vitestBin = path.join(serverDir, 'node_modules', 'vitest', 'vitest.mjs');

const child = spawn(process.execPath, [vitestBin, 'run', 'src/db/pg.integration.test.ts', ...process.argv.slice(2)], {
  cwd: serverDir,
  stdio: 'inherit',
  env: { ...process.env, GLORISK_INTEGRATION_PG: '1' },
});
child.on('exit', (code) => process.exit(code ?? 1));
