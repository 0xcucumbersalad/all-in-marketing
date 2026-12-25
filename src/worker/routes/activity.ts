import { Hono } from 'hono'
import type { AppEnv } from '../lib/http'

export const activityRoutes = new Hono<AppEnv>()
