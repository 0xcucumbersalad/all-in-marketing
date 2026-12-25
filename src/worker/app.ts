import { Hono } from 'hono'
import type { Me } from '../shared/contract'
import { getAuth } from './auth'
import { getDb } from './db'
import { type AppEnv, errorResponse, HttpError } from './lib/http'
import { activityRoutes } from './routes/activity'
import { adRoutes } from './routes/ads'
import { channelRoutes } from './routes/channels'
import { connectRoutes } from './routes/connect'
import { mediaRoutes } from './routes/media'
import { postRoutes } from './routes/posts'
import { publicMediaRoutes } from './routes/public-media'
import { settingsRoutes } from './routes/settings'
import { setupRoutes } from './routes/setup'

export const app = new Hono<AppEnv>()

app.onError((error, c) => errorResponse(c, error))
app.notFound((c) => c.json({ error: { code: 'not_found', message: 'There is nothing at this address.' } }, 404))

app.use(async (c, next) => {
  c.set('db', getDb(c.env))
  await next()
})

app.route('/', publicMediaRoutes)

// Cookies are sent by the browser whoever asks, so changes must come from our own pages.
app.use('/api/*', async (c, next) => {
  const changes = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)
  if (changes && c.req.header('origin') !== new URL(c.req.url).origin) {
    throw new HttpError(403, 'bad_origin', 'This request did not come from the app.')
  }
  await next()
  c.header('Cache-Control', 'no-store')
})

// Only what the app uses. Better Auth writes a rate limit row for every address
// it is asked for, so handing it all of them lets a stranger fill the database.
app.on('POST', ['/api/auth/sign-in/email', '/api/auth/sign-out'], (c) => getAuth(c.env, c.get('db'), c.req.url).handler(c.req.raw))
app.route('/api', setupRoutes)

// Everything below needs a signed-in owner.
app.use('/api/*', async (c, next) => {
  const session = await getAuth(c.env, c.get('db'), c.req.url).api.getSession({ headers: c.req.raw.headers })
  if (!session) {
    // Platforms send people back here as a page, where JSON would be no help.
    if (/^\/api\/connect\/\w+\/(start|callback)$/.test(c.req.path)) return c.redirect('/accounts?connect_error=signed_out')
    throw new HttpError(401, 'signed_out', 'Sign in to continue.')
  }
  c.set('userId', session.user.id)
  if (c.req.path === '/api/me') {
    const { id, name, email } = session.user
    return c.json<Me>({ user: { id, name, email } })
  }
  await next()
})

app.route('/api', postRoutes)
app.route('/api', channelRoutes)
app.route('/api', connectRoutes)
app.route('/api', settingsRoutes)
app.route('/api', mediaRoutes)
app.route('/api', activityRoutes)
app.route('/api', adRoutes)
