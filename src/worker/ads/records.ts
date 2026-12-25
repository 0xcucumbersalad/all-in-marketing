import { and, asc, desc, eq, gt, inArray, isNotNull, ne, notExists, or } from 'drizzle-orm'
import type { Ad, AdAccount, BoostablePost } from '../../shared/contract'
import { type Db, inList, schema } from '../db'
import { HttpError, notFound } from '../lib/http'
import { mediaUrl } from '../lib/serialize'

const { adAccounts, ads, channels, media, postMedia, posts, postTargets } = schema

// Reading ads and what they promote. Credentials are only ever read by `findAccount` and `findAd`.

export type AdRow = typeof ads.$inferSelect
export type AccountRow = typeof adAccounts.$inferSelect

const promotedColumns = {
  targetId: postTargets.id,
  postId: posts.id,
  body: posts.body,
  bodyOverride: postTargets.bodyOverride,
  status: postTargets.status,
  facebookPostId: postTargets.externalId,
  externalUrl: postTargets.externalUrl,
  publishedAt: postTargets.publishedAt,
  updatedAt: postTargets.updatedAt,
  platform: channels.platform,
  channelStatus: channels.status,
}

const channelColumns = {
  id: channels.id,
  handle: channels.handle,
  displayName: channels.displayName,
  avatarUrl: channels.avatarUrl,
  isDemo: channels.isDemo,
}

const accountColumns = {
  id: adAccounts.id,
  externalId: adAccounts.externalId,
  name: adAccounts.name,
  currency: adAccounts.currency,
  isDemo: adAccounts.isDemo,
}

const selectPromoted = (db: Db) =>
  db
    .select({ post: promotedColumns, channel: channelColumns })
    .from(postTargets)
    .innerJoin(posts, eq(posts.id, postTargets.postId))
    .innerJoin(channels, eq(channels.id, postTargets.channelId))

export type PromotedRow = Awaited<ReturnType<typeof selectPromoted>>[number]

/** Ads point at a post as `pageId_postId`. It is missing when a person told us that a post went live. Demo posts have ids of their own. */
export const hasFacebookId = ({ post, channel }: PromotedRow) => channel.isDemo || /^\d+_\d+$/.test(post.facebookPostId ?? '')

const toBoostable = ({ post, channel }: PromotedRow, thumbnails: Map<string, string>): BoostablePost => ({
  targetId: post.targetId,
  text: post.bodyOverride ?? post.body,
  thumbnailUrl: thumbnails.get(post.postId) ?? null,
  channel,
  publishedAt: post.publishedAt ?? post.updatedAt,
  externalUrl: post.externalUrl,
})

/** The first image of each post. */
async function findThumbnails(db: Db, postIds: string[]): Promise<Map<string, string>> {
  const rows = await db
    .select({ postId: postMedia.postId, key: media.key })
    .from(postMedia)
    .innerJoin(media, eq(media.id, postMedia.mediaId))
    .where(and(inList(postMedia.postId, postIds), eq(media.kind, 'image')))
    .orderBy(desc(postMedia.position))
  // Later entries win, so the lowest position does.
  return new Map(rows.map((row) => [row.postId, mediaUrl(row.key)]))
}

/** An account without a sign-in was disconnected, and is only kept for the ads it made. */
export const listAccounts = (db: Db): Promise<AdAccount[]> =>
  db
    .select(accountColumns)
    .from(adAccounts)
    .where(or(adAccounts.isDemo, isNotNull(adAccounts.credentials)))
    .orderBy(asc(adAccounts.isDemo), asc(adAccounts.name))

/** Deletes the saved sign-in. Refused while an ad could be spending, because we could no longer pause it. */
export async function disconnectAccount(db: Db, id: string): Promise<void> {
  // One that Meta turned down counts while its dates last, because Meta can still approve it and it would start.
  const couldSpend = or(inArray(ads.status, ['creating', 'active']), and(eq(ads.status, 'failed'), isNotNull(ads.externalAdId), gt(ads.endAt, Date.now())))
  const spending = db.select({ id: ads.id }).from(ads).where(and(eq(ads.adAccountId, adAccounts.id), couldSpend))
  const cleared = await db
    .update(adAccounts)
    .set({ credentials: null, tokenExpiresAt: null })
    .where(and(eq(adAccounts.id, id), eq(adAccounts.isDemo, false), notExists(spending)))
    .returning({ id: adAccounts.id })
  if (cleared.length > 0) return
  const account = await findAccount(db, id)
  if (!account || account.isDemo) throw notFound('That ad account')
  throw new HttpError(409, 'ads_running', `${account.name} has an ad that is running, or that Meta could still start. Pause or delete it under Ads first, because it could not be stopped from here afterwards.`)
}

export async function listBoostable(db: Db): Promise<BoostablePost[]> {
  const rows = await selectPromoted(db)
    .where(and(eq(channels.platform, 'facebook'), ne(channels.status, 'disconnected'), eq(postTargets.status, 'published')))
    .orderBy(desc(postTargets.publishedAt))
    .limit(200)
  const usable = rows.filter(hasFacebookId)
  const thumbnails = await findThumbnails(db, usable.map((row) => row.post.postId))
  return usable.map((row) => toBoostable(row, thumbnails))
}

export const findPromoted = async (db: Db, targetId: string): Promise<PromotedRow | null> =>
  (await selectPromoted(db).where(eq(postTargets.id, targetId)))[0] ?? null

export const findAccount = async (db: Db, id: string): Promise<AccountRow | null> => (await db.select().from(adAccounts).where(eq(adAccounts.id, id)))[0] ?? null

export async function findAd(db: Db, id: string): Promise<{ ad: AdRow; account: AccountRow }> {
  const [found] = await db.select({ ad: ads, account: adAccounts }).from(ads).innerJoin(adAccounts, eq(adAccounts.id, ads.adAccountId)).where(eq(ads.id, id))
  if (!found) throw notFound('That ad')
  return found
}

/** Ads as the app sees them, newest first, or just one. */
export async function readAds(db: Db, id?: string): Promise<Ad[]> {
  const rows = await db
    .select({ ad: ads, account: accountColumns, post: promotedColumns, channel: channelColumns })
    .from(ads)
    .innerJoin(adAccounts, eq(adAccounts.id, ads.adAccountId))
    .innerJoin(postTargets, eq(postTargets.id, ads.targetId))
    .innerJoin(posts, eq(posts.id, postTargets.postId))
    .innerJoin(channels, eq(channels.id, postTargets.channelId))
    .where(id === undefined ? undefined : eq(ads.id, id))
    .orderBy(desc(ads.createdAt), desc(ads.id))
  const thumbnails = await findThumbnails(db, rows.map((row) => row.post.postId))
  return rows.map(({ ad, account, post, channel }) => ({
    id: ad.id,
    name: ad.name,
    account,
    post: toBoostable({ post, channel }, thumbnails),
    dailyBudget: ad.dailyBudget,
    startAt: ad.startAt,
    endAt: ad.endAt,
    audience: ad.audience,
    status: ad.status,
    errorMessage: ad.errorMessage,
    createdAt: ad.createdAt,
  }))
}

export async function readAd(db: Db, id: string): Promise<Ad> {
  const [ad] = await readAds(db, id)
  if (!ad) throw notFound('That ad')
  return ad
}
