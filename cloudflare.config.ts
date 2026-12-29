import { bindings, defineConfig } from 'cf/config'

// Real IDs stay out of the repository. Deploying takes them from the environment;
// local development uses this placeholder, which package.json also names.
const databaseId = process.env.DIANOTE_D1_ID ?? '00000000-0000-4000-8000-000000000001'

export default defineConfig({
  worker: {
    name: 'dianote',
    compatibilityDate: '2026-12-01',
    entrypoint: 'worker/index.ts',
    assets: { notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*'] },
    env: {
      DB: bindings.d1({ name: 'dianote', id: databaseId }),
      FILES: bindings.r2({ name: 'dianote-files' }),
    },
  },
})
