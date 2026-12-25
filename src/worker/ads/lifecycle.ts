import { and, asc, eq, gt, inArray, isNotNull, lte, ne, or, type SQL, sql } from 'drizzle-orm'
import { type Ad, adTotal, type CreateAdInput } from '../../shared/contract'
import { type Db, schema } from '../db'
import { decryptJson } from '../lib/crypto'
import { describe, HttpError, log, notFound } from '../lib/http'
import { newId } from '../lib/ids'
import { demoAdsClient } from './demo'
import { MetaError, openGraph } from './graph'
import { metaAdsClient } from './meta'
import { formatMoney } from '../../shared/money'
import { assertCurrency } from './money'
import { type AccountRow, type AdRow, findAccount, findAd, findPromoted, hasFacebookId, readAd, readAds } from './records'
import type { AdsClient } from './types'

// The life of an ad. Two rules hold everywhere:
//
// 1. Meta shows an ad only while its campaign, ad set and ad are all active.
//    The campaign is switched on last and off first.
// 2. When our record cannot match Meta for a moment, or for good, it errs
//    towards "running", so nobody is told that an ad has stopped when it may
//    still be spending.
//
// Two requests can work on one ad at once. Each one marks the row before it
// talks to Meta (`mark`), and afterwards only trusts what it did if its own
// mark is still there.

const { ads } = schema

export interface AdsContext {
  db: Db
  env: Pick<Env, 'ENCRYPTION_KEY' | 'META_APP_SECRET'>
  fetch: typeof fetch
}

/** How often one ad's state is read from Meta, and how long a job may be silent before it counts as dead. */
const FRESH_MS = 5 * 60_000
const REFRESH_LIMIT = 20

/**
 * Changes the row while `when` holds, and returns the new `updatedAt`: always
 * higher than the last one, so it also says who changed the row last. Null
 * when the row is gone or `when` no longer holds.
 */
async function mark(db: Db, id: string, change: Partial<Omit<AdRow, 'updatedAt'>>, when?: SQL): Promise<number | null> {
  const [row] = await db
    .update(ads)
    .set({ ...change, updatedAt: sql`MAX(${Date.now()}, ${ads.updatedAt} + 1)` })
    .where(and(eq(ads.id, id), when))
    .returning({ updatedAt: ads.updatedAt })
  return row?.updatedAt ?? null
}
const markedBy = (at: number) => eq(ads.updatedAt, at)

async function openClient(ctx: AdsContext, account: AccountRow): Promise<AdsClient> {
  if (account.isDemo) return demoAdsClient(account)
  if (!ctx.env.META_APP_SECRET) throw new HttpError(503, 'meta_not_configured', 'Ads need META_APP_ID and META_APP_SECRET on the Worker. Add them, then connect Facebook again.')
  const reconnect = new HttpError(409, 'meta_auth', `The sign-in for the ad account ${account.name} has expired. Connect Facebook again on the Accounts screen, then retry.`)
  if (!account.credentials || (account.tokenExpiresAt !== null && account.tokenExpiresAt <= Date.now())) throw reconnect

  let token: string
  try {
    token = (await decryptJson<{ userToken: string }>(account.credentials, ctx.env.ENCRYPTION_KEY, `ad_account:${account.externalId}`)).userToken
  } catch {
    log('error', 'ad_account_credentials_unreadable', { adAccountId: account.id })
    throw reconnect
  }
  return metaAdsClient(await openGraph({ token, appSecret: ctx.env.META_APP_SECRET, fetch: ctx.fetch }), account)
}

// ------------------------------------------------------------------- create

export async function createAd(ctx: AdsContext, input: CreateAdInput): Promise<Ad> {
  const { db } = ctx
  const now = Date.now()
  if (input.endAt <= now) throw new HttpError(422, 'in_the_past', 'That end time has passed. Pick a later one.')
  if (input.startAt < now - 3_600_000) throw new HttpError(422, 'in_the_past', 'That start time has passed. Pick a later one.')

  const { account, facebookPostId } = await findPair(db, input)
  if (!account.isDemo) assertCurrency(account.currency)
  const client = await openClient(ctx, account)
  const { adAccountId, targetId, ...wanted } = input
  const spec = { id: newId(), ...wanted }
  const plan = await client.plan(spec)

  await db.insert(ads).values({ ...spec, adAccountId, targetId, status: 'creating', createdAt: now, updatedAt: now })
  let campaignId: string | null = null
  try {
    campaignId = await client.createCampaign(spec, plan)
    await saveProgress(db, spec.id, { campaignId })
    const adSetId = await client.createAdSet(spec, plan, campaignId)
    await saveProgress(db, spec.id, { adSetId })
    const creativeId = await client.createCreative(spec, facebookPostId)
    await saveProgress(db, spec.id, { creativeId })
    const externalAdId = await client.createAd(spec, adSetId, creativeId)
    await saveProgress(db, spec.id, { externalAdId, status: 'paused' })
  } catch (error) {
    await abandon(db, client, spec.id, campaignId, error)
    throw error
  }
  return readAd(db, spec.id)
}

async function findPair(db: Db, input: CreateAdInput) {
  const [account, promoted] = await Promise.all([findAccount(db, input.adAccountId), findPromoted(db, input.targetId)])
  if (!account) throw new HttpError(422, 'unknown_ad_account', 'That ad account is no longer connected. Reload and pick another.')
  if (!promoted) throw new HttpError(422, 'unknown_post', 'That post no longer exists. Reload and pick another.')
  const { post, channel } = promoted
  if (post.platform !== 'facebook') throw new HttpError(422, 'not_promotable', 'Only Facebook Page posts can be promoted.')
  if (post.status !== 'published') throw new HttpError(422, 'not_promotable', 'This post is not published yet. Promote it once it is live.')
  if (channel.isDemo && !account.isDemo) {
    throw new HttpError(422, 'demo_mismatch', 'This is a demo post, so it does not exist on Facebook. Promote it from a demo ad account, or pick a real post.')
  }
  if (!channel.isDemo && account.isDemo) {
    throw new HttpError(422, 'demo_mismatch', 'A demo ad account cannot promote a real post. Pick a real ad account, or a demo post.')
  }
  if (post.channelStatus === 'disconnected') throw new HttpError(422, 'not_promotable', `${channel.displayName} is no longer connected. Connect it again to promote its posts.`)
  if (!hasFacebookId(promoted)) throw new HttpError(422, 'not_promotable', 'We do not have the Facebook id of this post, so it can only be promoted from Meta Ads Manager.')
  return { account, facebookPostId: post.facebookPostId ?? '' }
}

/** Only while the ad is still being created: if it was given up on meanwhile, this job must stop and clean up. */
async function saveProgress(db: Db, id: string, progress: Partial<AdRow>): Promise<void> {
  const saved = await mark(db, id, progress, eq(ads.status, 'creating'))
  if (saved === null) throw new HttpError(409, 'ad_given_up', 'This ad was removed while it was being created. Nothing is running.')
}

/**
 * Takes back a half-made ad. The creative stays: it cannot run by itself, and
 * Meta hands out the same one again when a post is promoted twice, so another
 * ad may be using it.
 */
async function abandon(db: Db, client: AdsClient, id: string, campaignId: string | null, cause: unknown): Promise<void> {
  let left = ''
  if (!campaignId && cause instanceof MetaError && cause.unclear) {
    left = ' Meta may have kept an empty, paused campaign with this name. It cannot spend anything.'
  }
  if (campaignId) {
    try {
      await client.removeCampaign(campaignId)
    } catch (error) {
      log('warn', 'ad_cleanup_failed', { adId: id, campaignId, error: describe(error) })
      left = ' A paused campaign is still in Meta Ads Manager. It cannot spend anything. Delete this ad to remove it.'
    }
  }
  const reason = cause instanceof HttpError ? cause.message : 'Something broke on our side while this ad was being made. Nothing is running. Create it again.'
  try {
    await mark(db, id, {
      status: 'failed',
      errorMessage: reason + left,
      ...(left ? { campaignId } : { campaignId: null, adSetId: null, creativeId: null, externalAdId: null }),
    })
  } catch (error) {
    // The row stays at `creating`, and settleOverdue marks it failed later. The first error matters more.
    log('error', 'ad_failure_not_saved', { adId: id, campaignId, error: describe(error) })
  }
}

// ----------------------------------------------------------- start and stop

const NOT_STARTABLE: Record<Exclude<AdRow['status'], 'paused'>, string> = {
  creating: 'This ad is still being created. Wait a moment and try again.',
  active: 'This ad is already running.',
  ended: 'This ad has ended. Create a new one to promote the post again.',
  failed: 'This ad cannot run. Delete it and create it again.',
}

export async function activateAd(ctx: AdsContext, id: string, confirmedTotal: number): Promise<Ad> {
  const { db } = ctx
  const { ad, account } = await findAd(db, id)
  if (ad.status !== 'paused') throw new HttpError(409, 'not_startable', NOT_STARTABLE[ad.status])
  if (ad.endAt <= Date.now()) throw new HttpError(409, 'ended', 'The end time of this ad has passed. Create a new one with later dates.')
  const total = adTotal(ad)
  if (confirmedTotal !== total) {
    throw new HttpError(409, 'total_changed', `The numbers changed: this ad can now spend up to ${formatMoney(total, account.currency)}. Check it and confirm again.`)
  }
  const { campaignId, adSetId, externalAdId } = ad
  if (!campaignId || !adSetId || !externalAdId) throw new HttpError(409, 'not_startable', NOT_STARTABLE.failed)

  const client = await openClient(ctx, account)
  if (!(await client.isUnchanged(ad, adSetId))) {
    throw new HttpError(409, 'changed_at_meta', 'The budget or end date of this ad was changed in Meta Ads Manager, so the total shown here is wrong. Start it there, or delete it and create it again.')
  }

  // Recorded as running before Meta is told. If this job dies halfway, the
  // record says too much rather than too little, and the next refresh fixes it.
  const claim = await mark(db, id, { status: 'active', errorMessage: null }, eq(ads.status, 'paused'))
  if (claim === null) throw new HttpError(409, 'not_startable', 'This ad was started or changed a moment ago. Reload to see where it stands.')

  let campaignTouched = false
  try {
    await client.setStatus(externalAdId, 'ACTIVE')
    await client.setStatus(adSetId, 'ACTIVE')
    campaignTouched = true
    await client.setStatus(campaignId, 'ACTIVE')
  } catch (error) {
    await rollBack(db, client, ad, claim, error, campaignTouched)
    throw error
  }

  if ((await mark(db, id, {}, markedBy(claim))) === null) {
    // Someone pressed Pause while it was starting, and our last request may have undone that.
    const stopped = new HttpError(409, 'paused_meanwhile', 'This ad was paused while it was starting, so it is not running.')
    await rollBack(db, client, ad, claim, stopped, true)
    throw stopped
  }
  return readAd(db, id)
}

const MAY_BE_RUNNING = 'This ad may still be running. Press Pause again, or pause it in Meta Ads Manager.'

/** Puts everything back to paused. Throws its own error when Meta will not confirm that. */
async function rollBack(db: Db, client: AdsClient, ad: AdRow, claim: number, cause: unknown, campaignTouched: boolean): Promise<void> {
  const problem = await pauseLevels(client, ad)
  // We did not start the campaign, but it may have been running already, started in Ads Manager.
  const stopped = problem === null || (!campaignTouched && (await isStopped(client, ad.externalAdId)))
  const reason = cause instanceof HttpError ? cause.message : 'Something broke on our side while this ad was being started.'
  if (stopped) {
    // If the row says `active` with another mark, someone has started it again since. Leave that be.
    await mark(db, ad.id, { status: 'paused', errorMessage: reason }, or(ne(ads.status, 'active'), markedBy(claim)))
    return
  }
  const warning = `${reason} ${MAY_BE_RUNNING}`
  await mark(db, ad.id, { status: 'active', errorMessage: warning })
  throw new HttpError(502, 'not_paused', warning)
}

/** False unless Meta says so. */
const isStopped = (client: AdsClient, externalAdId: string | null): Promise<boolean> =>
  externalAdId === null ? Promise.resolve(false) : client.delivery(externalAdId).then(({ state }) => state !== 'active', () => false)

/**
 * The campaign first, because that alone stops all spending. Then the ad set
 * and ad, so that starting again takes all three. One paused level is enough.
 * Returns null when the ad has stopped, otherwise what Meta said.
 */
async function pauseLevels(client: AdsClient, levels: Pick<AdRow, 'campaignId' | 'adSetId' | 'externalAdId'>): Promise<unknown> {
  const attempt = (id: string) => client.setStatus(id, 'PAUSED').then(() => null, (error: unknown) => error)
  if (!levels.campaignId) return null
  const campaign = await attempt(levels.campaignId)
  const others = await Promise.all([levels.adSetId, levels.externalAdId].filter((id) => id !== null).map(attempt))
  if (campaign === null || others.includes(null)) return null
  // A campaign deleted at Meta cannot be changed, and does not run either.
  const removed = await client.isRemoved(levels.campaignId).catch(() => false)
  return removed ? null : campaign
}

export async function pauseAd(ctx: AdsContext, id: string): Promise<Ad> {
  const { db } = ctx
  // Whatever our record says: it may be wrong, and pausing twice does no harm.
  const { ad, account } = await findAd(db, id)
  // Marked before Meta is told, so a start that is under way notices and stops too.
  const claim = await mark(db, id, {})
  if (claim === null) throw notFound('That ad')
  if (ad.campaignId) {
    const problem = await openClient(ctx, account).then((client) => pauseLevels(client, ad)).catch((error: unknown) => error)
    if (problem !== null) {
      log('error', 'ad_not_paused', { adId: id, campaignId: ad.campaignId, error: describe(problem) })
      throw new HttpError(502, 'not_paused', `${problem instanceof HttpError ? problem.message : 'Meta did not confirm the pause.'} ${MAY_BE_RUNNING}`)
    }
  }
  await mark(db, id, { status: ad.endAt <= Date.now() ? 'ended' : 'paused', errorMessage: null }, and(eq(ads.status, 'active'), markedBy(claim)))
  return readAd(db, id)
}

// ------------------------------------------------------------------- delete

export async function deleteAd(ctx: AdsContext, id: string): Promise<void> {
  const { db } = ctx
  const { ad, account } = await findAd(db, id)
  const now = Date.now()
  if (ad.status === 'active' && ad.endAt > now) throw new HttpError(409, 'running', 'This ad is running. Pause it first, then delete it.')
  if (ad.status === 'creating' && ad.updatedAt > now - FRESH_MS) throw new HttpError(409, 'creating', 'This ad is still being created. Try again in a few minutes.')

  // Taking it out of `paused` first means nobody can start it while it is being deleted.
  const claim = await mark(db, id, { status: 'failed', errorMessage: 'Deleting this ad did not finish. Delete it again.' }, markedBy(ad.updatedAt))
  if (claim === null) throw new HttpError(409, 'changed', 'This ad changed a moment ago. Reload to see where it stands.')

  if (ad.campaignId) {
    try {
      await removeAtMeta(await openClient(ctx, account), ad.campaignId, ad.endAt <= now)
    } catch (error) {
      await mark(db, id, { status: ad.status, errorMessage: ad.errorMessage }, markedBy(claim))
      throw error
    }
  }
  await db.delete(ads).where(eq(ads.id, id))
}

async function removeAtMeta(client: AdsClient, campaignId: string, over: boolean): Promise<void> {
  try {
    await client.removeCampaign(campaignId)
  } catch (error) {
    if (await client.isRemoved(campaignId).catch(() => false)) return
    // "Missing" can also mean we lost access. Past its end time an ad cannot spend, so forgetting it is safe.
    if (over && error instanceof MetaError && error.reason === 'missing') return
    throw error
  }
}

// --------------------------------------------------------------------- list

export async function listAds(ctx: AdsContext): Promise<Ad[]> {
  const now = Date.now()
  await settleOverdue(ctx.db, now)
  await refreshStale(ctx, now)
  return readAds(ctx.db)
}

async function settleOverdue(db: Db, now: number): Promise<void> {
  await db.batch([
    db
      .update(ads)
      .set({ status: 'ended', errorMessage: null, updatedAt: now })
      .where(and(eq(ads.status, 'active'), lte(ads.endAt, now))),
    db
      .update(ads)
      .set({ status: 'failed', errorMessage: 'We stopped partway through making this ad. Nothing is running. Delete it, then create it again.', updatedAt: now })
      .where(and(eq(ads.status, 'creating'), lte(ads.updatedAt, now - FRESH_MS))),
  ])
}

/** Catches ads that were started, paused, removed or turned down on Meta's side. Meta being down changes nothing. */
async function refreshStale(ctx: AdsContext, now: number): Promise<void> {
  const { db } = ctx
  const stale = await db
    .select({ ad: ads, account: schema.adAccounts })
    .from(ads)
    .innerJoin(schema.adAccounts, eq(schema.adAccounts.id, ads.adAccountId))
    .where(
      and(
        eq(schema.adAccounts.isDemo, false),
        // Failed too: Meta can still approve an ad it first turned down.
        inArray(ads.status, ['active', 'paused', 'failed']),
        isNotNull(ads.externalAdId),
        gt(ads.endAt, now),
        lte(ads.updatedAt, now - FRESH_MS),
      ),
    )
    .orderBy(asc(ads.updatedAt))
    .limit(REFRESH_LIMIT)

  const clients = new Map<string, Promise<AdsClient>>()
  await Promise.all(
    stale.map(async ({ ad, account }) => {
      const client = clients.get(account.id) ?? openClient(ctx, account)
      clients.set(account.id, client)
      try {
        await refreshOne(db, client, ad)
      } catch (error) {
        log('warn', 'ad_refresh_failed', { adId: ad.id, error: describe(error) })
      }
    }),
  )
}

const STATUS_FOR = { active: 'active', paused: 'paused', rejected: 'failed', removed: 'ended' } as const

async function refreshOne(db: Db, client: Promise<AdsClient>, ad: AdRow): Promise<void> {
  // Claimed first, so two open tabs ask once, and an outage is not asked about on every load.
  const claim = await mark(db, ad.id, {}, markedBy(ad.updatedAt))
  if (claim === null) return
  const { state, note } = await (await client).delivery(ad.externalAdId!)
  // Dropped if the ad was started or paused here while Meta was answering.
  await mark(db, ad.id, { status: STATUS_FOR[state], errorMessage: note }, markedBy(claim))
}
