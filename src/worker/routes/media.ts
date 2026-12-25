import { Hono } from 'hono'
import type { AppEnv } from '../lib/http'

export const mediaRoutes = new Hono<AppEnv>()
