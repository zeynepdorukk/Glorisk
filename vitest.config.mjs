import { defineConfig } from 'vitest/config';

// The backend lives in server/ with its own vitest config and deps.
export default defineConfig({
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', 'server/**'],
  },
});
