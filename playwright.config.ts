import { defineConfig } from '@playwright/test'

const state = 'test-results/state'

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results/output',
  timeout: 20_000,
  expect: { timeout: 5_000 },
  // Each test makes its own items, so they can run side by side.
  fullyParallel: true,
  workers: 5,
  use: { channel: 'chrome', baseURL: 'http://localhost:5199', permissions: ['clipboard-read', 'clipboard-write'], trace: 'retain-on-failure', viewport: { width: 1280, height: 800 } },
  webServer: {
    // A fresh database every time, never your own notes.
    command: `rm -rf ${state} && npm run db:migrate && npx vite --port 5199 --bypass-lock`,
    env: { DIANOTE_STATE: state },
    url: 'http://localhost:5199/api/sync',
    reuseExistingServer: false,
  },
})
