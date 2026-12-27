import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  // GitHub Pages serves this project under /Glorisk/. The dev server keeps the
  // root so that local URLs stay short.
  // Do not add a manualChunks map here: forcing React and Recharts into
  // separate named vendor chunks produced a circular chunk import (React used
  // a helper exported by the chart chunk, which itself imported React) and
  // blanked the production site. Rollup's automatic splitting keeps lazy
  // views out of the entry chunk without creating that cycle; `npm run
  // verify:bundle` guards the built asset graph.
  base: mode === 'production' ? '/Glorisk/' : '/',
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
}))
