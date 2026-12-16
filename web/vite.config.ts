import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // Local read-only demo bundles Recharts + the full mock dataset in one
    // initial chunk; the 500kB default warning is expected here.
    chunkSizeWarningLimit: 1000,
  },
  server: {
    fs: {
      // Allow Vite dev server to read shared/mock-data.json from the workspace root.
      allow: [fileURLToPath(new URL('../', import.meta.url))],
    },
  },
});
