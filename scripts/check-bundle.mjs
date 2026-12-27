/**
 * Guards the production bundle against circular static chunk imports.
 *
 * A manualChunks split once put React and Recharts into separate vendor
 * chunks that imported each other. The browser executed the React chunk
 * second, so its first dependency was still uninitialised and the page
 * blanked before mount. Rollup does not warn about that cycle, so check the
 * built chunk graph explicitly after `vite build`.
 *
 * Dynamic imports (lazy views) are intentionally ignored: they do not block
 * evaluation of the importing chunk.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assetsDir = path.join(root, 'dist', 'assets');

let files;
try {
  files = (await fs.readdir(assetsDir)).filter((file) => file.endsWith('.js'));
} catch (error) {
  console.error(`[check-bundle] cannot read ${assetsDir}: ${error.message}`);
  process.exit(1);
}

const chunkFiles = new Set(files);
const graph = new Map();

// Rollup's ES output uses `import ... from "./chunk.js"`, side-effect
// `import "./chunk.js"`, and re-export `export ... from "./chunk.js"` forms.
const staticImport = /(?:from|import)\s*["'](\.\/[^"']+\.js)["']/g;

for (const file of files) {
  const code = await fs.readFile(path.join(assetsDir, file), 'utf8');
  const dependencies = new Set();
  for (const match of code.matchAll(staticImport)) {
    const target = match[1].slice(2);
    if (chunkFiles.has(target)) dependencies.add(target);
  }
  graph.set(file, [...dependencies]);
}

const state = new Map();
const stack = [];
const cycles = [];

function visit(file) {
  const current = state.get(file);
  if (current === 'done') return;
  if (current === 'visiting') {
    const start = stack.indexOf(file);
    cycles.push([...stack.slice(start), file].join(' -> '));
    return;
  }
  state.set(file, 'visiting');
  stack.push(file);
  for (const dependency of graph.get(file) ?? []) visit(dependency);
  stack.pop();
  state.set(file, 'done');
}

for (const file of files) visit(file);

if (cycles.length > 0) {
  console.error(`[check-bundle] ${cycles.length} circular static chunk import(s) found:`);
  for (const cycle of new Set(cycles)) console.error(`  - ${cycle}`);
  process.exit(1);
}

console.log(`[check-bundle] ok: ${files.length} JS chunks, no circular static imports`);
