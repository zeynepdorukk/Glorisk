/**
 * Runs the schema + RLS validation suite against an ephemeral
 * in-process Postgres (PGlite): local stubs first (roles + a minimal
 * auth schema, for vanilla Postgres only), then both migrations,
 * then the persona assertions in schema_validation.sql.
 *
 * Usage: npm run test:schema
 * Exits non-zero on the first failing file/assertion.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

const files = [
  'supabase/tests/_local_stubs.sql',
  'supabase/migrations/20261226120000_core_schema.sql',
  'supabase/migrations/20261226120100_rls_policies.sql',
  'supabase/migrations/20261226120200_imports_and_constraints.sql',
  'supabase/migrations/20261226120300_invitations.sql',
  'supabase/migrations/20261226120400_org_isolation_hardening.sql',
  'supabase/tests/schema_validation.sql',
];

const db = new PGlite();
try {
  for (const file of files) {
    const sql = await readFile(path.join(repoRoot, file), 'utf8');
    await db.exec(sql);
    console.log('OK  ', file);
  }
  const tables = await db.query(
    "select count(*)::int as n from information_schema.tables where table_schema = 'public'",
  );
  const policies = await db.query(
    "select count(*)::int as n from pg_policies where schemaname = 'public'",
  );
  console.log(`public tables: ${tables.rows[0].n} | RLS policies: ${policies.rows[0].n}`);
  console.log('[schema-validation] all assertions passed');
} catch (error) {
  console.error('[schema-validation] FAILED:', error?.message ?? error);
  process.exitCode = 1;
} finally {
  await db.close();
}
