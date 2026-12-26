import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  // GitHub Pages serves this project under /Glorisk/. The dev server keeps the
  // root so that local URLs stay short.
  base: mode === 'production' ? '/Glorisk/' : '/',
  build: {
    rollupOptions: {
      output: {
        // Stable vendor chunks: React/Leaflet/Recharts change rarely,
        // so returning visitors keep them cached while app code moves.
        // Chart and map code are only reached via lazy views, so these
        // chunks stay out of the first paint either way.
        manualChunks(id) {
          const normalized = id.replaceAll('\\', '/');
          if (normalized.includes('node_modules/recharts/')) return 'vendor-charts';
          if (normalized.includes('node_modules/leaflet/') || normalized.includes('node_modules/react-leaflet/')) return 'vendor-map';
          if (
            normalized.includes('node_modules/react-dom/') ||
            normalized.includes('node_modules/react/') ||
            normalized.includes('node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
}))
