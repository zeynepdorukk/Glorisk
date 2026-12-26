/**
 * Node entrypoint for local development (`npm run dev` in server/).
 * Production wiring (Phase 1): Supabase/Postgres repositories, R2
 * storage and a Workers fetch export replace the in-memory/file
 * adapters assembled here — the app factory itself is unchanged.
 */

import { serve } from '@hono/node-server';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { FileGlobalRepo } from './db/fileGlobal.js';
import { createMemoryRepositories } from './db/memory.js';
import { createLogger } from './logger.js';

const log = createLogger();
const config = loadConfig();

const serverSrcDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(serverSrcDir, '../..');
const repos = createMemoryRepositories(new FileGlobalRepo(path.join(repoRoot, 'public', 'data')));
const app = createApp({ config, repos, log });

serve({ fetch: app.fetch, port: config.port }, (info) => {
  log.info('glorisk api listening', { port: info.port, aiProvider: config.aiProvider, devAuth: config.allowDevAuth });
});

export default app;
