import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootPackage = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as { version?: string };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __TOKENLENS_VERSION__: JSON.stringify(rootPackage.version ?? '0.1.0'),
  },
  build: {
    // Local read-only demo bundles Recharts + the full mock dataset in one
    // initial chunk; the 500kB default warning is expected here.
    chunkSizeWarningLimit: 1000,
  },
  server: {
    proxy: {
      // Live local data: the TokenLens server (127.0.0.1:8787) serves
      // /api/sessions etc. read-only from local OpenCode logs.
      '/api': 'http://127.0.0.1:8787',
    },
    fs: {
      // Allow Vite dev server to read shared/mock-data.json from the workspace root.
      allow: [fileURLToPath(new URL('../', import.meta.url))],
    },
  },
});
