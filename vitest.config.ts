import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Does not extend vite.config.ts: the Cloudflare plugin there serves the
// Worker, while these are plain unit tests with injected fetch and database.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'] },
  resolve: {
    alias: {
      '@shared': path.resolve(import.meta.dirname, './src/shared'),
      '@': path.resolve(import.meta.dirname, './src/app'),
    },
  },
})
