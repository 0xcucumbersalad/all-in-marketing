import { Hono } from 'hono'
import { activateAdSchema, createAdSchema } from '../../shared/contract'
import { type AdsContext, activateAd, createAd, deleteAd, listAds, pauseAd } from '../ads/lifecycle'
import { disconnectAccount, listAccounts, listBoostable } from '../ads/records'
import { type AppContext, type AppEnv, readJson } from '../lib/http'
import { applySettings } from '../lib/settings'

export const adRoutes = new Hono<AppEnv>()
adRoutes.use('/ads/*', applySettings)

const contextOf = (c: AppContext): AdsContext => ({ db: c.get('db'), env: c.env, fetch: (input, init) => fetch(input, init) })

/** Keeps going if the browser leaves halfway, so that a started change at Meta is also finished or undone. */
function finish<T>(c: AppContext, work: Promise<T>): Promise<T> {
  c.executionCtx.waitUntil(work.catch(() => undefined))
  return work
}

adRoutes.get('/ads/accounts', async (c) => c.json(await listAccounts(c.get('db'))))

adRoutes.delete('/ads/accounts/:id', async (c) => {
  await disconnectAccount(c.get('db'), c.req.param('id'))
  return c.body(null, 204)
})

adRoutes.get('/ads/boostable', async (c) => c.json(await listBoostable(c.get('db'))))

adRoutes.get('/ads', async (c) => c.json(await listAds(contextOf(c))))

/** Makes the ad, paused. It costs nothing until it is activated. */
adRoutes.post('/ads', async (c) => {
  const input = await readJson(c, createAdSchema)
  return c.json(await finish(c, createAd(contextOf(c), input)), 201)
})

adRoutes.post('/ads/:id/activate', async (c) => {
  const { confirmedTotal } = await readJson(c, activateAdSchema)
  return c.json(await finish(c, activateAd(contextOf(c), c.req.param('id'), confirmedTotal)))
})

adRoutes.post('/ads/:id/pause', async (c) => c.json(await finish(c, pauseAd(contextOf(c), c.req.param('id')))))

adRoutes.delete('/ads/:id', async (c) => {
  await finish(c, deleteAd(contextOf(c), c.req.param('id')))
  return c.body(null, 204)
})
