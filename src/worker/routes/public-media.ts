import { Hono } from 'hono'
import type { AppEnv } from '../lib/http'

/** Serves `/m/:key` to anyone with the link, because Meta downloads media from here. No sign-in. */
export const publicMediaRoutes = new Hono<AppEnv>()
