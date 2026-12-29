import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  server: { port: 5180, strictPort: true, watch: { ignored: ['**/local-data/**', '**/test-results/**'] } },
  // Lets the browser tests run while the app is open.
  cacheDir: process.env.DIANOTE_STATE ? 'node_modules/.vite-test' : 'node_modules/.vite',
  plugins: [
    react(),
    // Your notes live in local-data/. Browser tests use a folder of their own.
    cloudflare({ persistState: { path: process.env.DIANOTE_STATE ?? 'local-data' } }),
  ],
})
