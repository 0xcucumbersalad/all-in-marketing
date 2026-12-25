import { Hono } from 'hono'
import type { AppEnv } from '../lib/http'

export const channelRoutes = new Hono<AppEnv>()
