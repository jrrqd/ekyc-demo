import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Single source of truth for the site base. Must match `base` below and the
// LIVENESS_BASE env var the backend reads.
const BASE = '/liveness/';

export default defineConfig({
  base: BASE,
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      // The app calls <base>/api/..., so the base-prefixed form must reach
      // FastAPI with the /liveness prefix stripped. `${BASE}api` (not
      // `${BASE}/api`) avoids a double slash when BASE already ends in /.
      '/api': 'http://localhost:8000',
      [`${BASE.replace(/\/$/, '')}/api`]: {
        target: 'http://localhost:8000',
        rewrite: (path) => path.replace(new RegExp(`^${BASE.replace(/\/$/, '')}`), ''),
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
  },
});