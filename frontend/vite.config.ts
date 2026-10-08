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
      // The app calls <base>/api/sessions, so both the bare and the
      // base-prefixed form need to reach the FastAPI dev server.
      '/api': 'http://localhost:8000',
      [`${BASE}/api`]: 'http://localhost:8000',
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