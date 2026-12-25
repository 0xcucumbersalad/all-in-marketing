import { Hono } from 'hono'
import type { AppEnv } from '../lib/http'

export const adRoutes = new Hono<AppEnv>()
