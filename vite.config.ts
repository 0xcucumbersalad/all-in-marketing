import path from 'node:path'
import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/**
 * Cron Triggers do not fire on their own in local development. This calls the
 * Worker's scheduled handler at the top of every minute, so a post scheduled
 * on localhost goes out on time just as it would in production.
 */
function localCron(): Plugin {
  return {
    name: 'local-cron',
    apply: 'serve',
    configureServer(server) {
      let timer: NodeJS.Timeout
      const tick = async () => {
        const address = server.httpServer?.address()
        if (address && typeof address === 'object') {
          await fetch(`http://localhost:${address.port}/cdn-cgi/handler/scheduled?cron=*+*+*+*+*`).catch(() => {})
        }
        schedule()
      }
      const schedule = () => {
        timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 250)
      }
      schedule()
      server.httpServer?.once('close', () => clearTimeout(timer))
    },
  }
}

export default defineConfig({
  plugins: [cloudflare(), react(), tailwindcss(), localCron()],
  // 127.0.0.1 answers for localhost too, and X only sends people back to the first.
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5180), strictPort: true, watch: { ignored: ['**/.claude/**', '**/.wrangler/**'] } },
  resolve: {
    alias: {
      '@shared': path.resolve(import.meta.dirname, './src/shared'),
      '@': path.resolve(import.meta.dirname, './src/app'),
    },
  },
})
