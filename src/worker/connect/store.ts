import { and, eq, gt, isNotNull, isNull, lt, lte, ne } from 'drizzle-orm'
import type { Channel, ConnectChoice, ConnectProvider } from '../../shared/contract'
import type { PlatformId } from '../../shared/platforms'
import { type Db, inList, schema } from '../db'
import { decryptJson, encryptJson } from '../lib/crypto'
import { HttpError } from '../lib/http'
import { newId } from '../lib/ids'
import { toChannel } from '../lib/serialize'
import { PlatformError } from '../platforms/errors'
import type { ConnectedAccount, PlatformAdapter } from '../platforms/types'
import { plainFetch } from './index'

const { adAccounts, channels, connectSessions } = schema
type ChannelRow = typeof channels.$inferSelect

// ---------------------------------------------------------------- sessions

export const SESSION_SECONDS = 15 * 60
const sessionContext = (id: string) => `connect:${id}`

/** Starts a sign-in, and clears out ones that ran out, whose tokens should not linger. */
export async function openSession(db: Db, provider: ConnectProvider) {
  const now = Date.now()
  const session = { id: newId(32), provider, codeVerifier: newId(64), expiresAt: now + SESSION_SECONDS * 1_000 }
  await db.batch([db.delete(connectSessions).where(lte(connectSessions.expiresAt, now)), db.insert(connectSessions).values(session)])
  return session
}

/**
 * Takes the session out of the table, so of two callbacks with the same state
 * only one goes on. It goes even when the provider is wrong or time is up:
 * a state that has been shown once is spent.
 */
export async function claimSession(db: Db, id: string, provider: ConnectProvider) {
  const [row] = await db
    .delete(connectSessions)
    .where(and(eq(connectSessions.id, id), isNull(connectSessions.accounts)))
    .returning()
  return row && row.provider === provider && row.expiresAt > Date.now() ? row : null
}

/** Puts the session back with what was found, for the person to pick from. The code verifier has done its work. */
export async function parkAccounts(env: Env, db: Db, session: { id: string; provider: ConnectProvider }, found: ConnectedAccount[]): Promise<void> {
  await db.insert(connectSessions).values({
    id: session.id,
    provider: session.provider,
    codeVerifier: '',
    accounts: await encryptJson(found, env.ENCRYPTION_KEY, sessionContext(session.id)),
    expiresAt: Date.now() + SESSION_SECONDS * 1_000,
  })
}

export async function readParked(env: Env, db: Db, id: string): Promise<ConnectedAccount[] | null> {
  const [row] = await db
    .select({ accounts: connectSessions.accounts })
    .from(connectSessions)
    .where(and(eq(connectSessions.id, id), isNotNull(connectSessions.accounts), gt(connectSessions.expiresAt, Date.now())))
  return row?.accounts ? decryptJson<ConnectedAccount[]>(row.accounts, env.ENCRYPTION_KEY, sessionContext(id)) : null
}

export const closeSession = (db: Db, id: string) => db.delete(connectSessions).where(eq(connectSessions.id, id))

// ---------------------------------------------------------------- accounts

type FoundChannel = ConnectedAccount & { platform: PlatformId }
const isChannel = (account: ConnectedAccount): account is FoundChannel => account.platform !== 'meta_ads'

// Whoever decrypts these must use the same contexts.
const channelContext = ({ platform, externalId }: { platform: PlatformId; externalId: string }) => `channel:${platform}:${externalId}`
const adAccountContext = (externalId: string) => `ad_account:${externalId}`

const keyOf = (account: { platform: string; externalId: string }) => `${account.platform}:${account.externalId}`

export async function toChoices(db: Db, found: ConnectedAccount[]): Promise<ConnectChoice[]> {
  const ids = found.map((account) => account.externalId)
  const [channelRows, adRows] = await db.batch([
    db
      .select({ platform: channels.platform, externalId: channels.externalId })
      .from(channels)
      .where(and(inList(channels.externalId, ids), ne(channels.status, 'disconnected'))),
    db.select({ externalId: adAccounts.externalId }).from(adAccounts).where(inList(adAccounts.externalId, ids)),
  ])
  const connected = new Set([...channelRows.map(keyOf), ...adRows.map((row) => keyOf({ platform: 'meta_ads', ...row }))])
  return found.map((account) => ({
    key: keyOf(account),
    kind: account.kind,
    platform: account.platform,
    handle: account.handle,
    displayName: account.displayName,
    avatarUrl: account.avatarUrl,
    alreadyConnected: connected.has(keyOf(account)),
  }))
}

const sealChannel = (env: Env, account: FoundChannel) => encryptJson(account.credentials, env.ENCRYPTION_KEY, channelContext(account))

/** Adds the account, or gives the row it already has a new sign-in, so its posts and history stay with it. */
function upsertChannel(db: Db, account: FoundChannel, credentials: string) {
  const now = Date.now()
  const current = {
    handle: account.handle,
    displayName: account.displayName,
    avatarUrl: account.avatarUrl,
    credentials,
    tokenExpiresAt: account.tokenExpiresAt,
    refreshLockedUntil: 0,
    status: 'active' as const,
    statusReason: null,
    updatedAt: now,
  }
  return db
    .insert(channels)
    .values({ id: newId(), platform: account.platform, externalId: account.externalId, createdAt: now, ...current })
    .onConflictDoUpdate({ target: [channels.platform, channels.externalId], set: current })
    .returning()
}

function upsertAdAccount(db: Db, account: ConnectedAccount, credentials: string) {
  // Budgets are in this currency, so a guess could cost money.
  if (!account.currency) {
    throw new HttpError(502, 'no_currency', `Meta did not say which currency ${account.displayName} uses, so it cannot be connected. Leave it out and connect the rest.`)
  }
  const current = { name: account.displayName, currency: account.currency, credentials, tokenExpiresAt: account.tokenExpiresAt }
  return db
    .insert(adAccounts)
    .values({ id: newId(), externalId: account.externalId, createdAt: Date.now(), ...current })
    .onConflictDoUpdate({ target: adAccounts.externalId, set: current })
}

export async function saveChannel(env: Env, db: Db, account: ConnectedAccount): Promise<Channel> {
  if (!isChannel(account)) throw new Error('An ad account is not a channel.')
  const [row] = await upsertChannel(db, account, await sealChannel(env, account))
  return toChannel(row!)
}

/** Saves everything picked and ends the session, or does neither. */
export async function savePicked(env: Env, db: Db, sessionId: string, picked: ConnectedAccount[]): Promise<Channel[]> {
  const statements = await Promise.all(
    picked.map(async (account) => {
      const credentials = isChannel(account)
        ? await sealChannel(env, account)
        : await encryptJson(account.credentials, env.ENCRYPTION_KEY, adAccountContext(account.externalId))
      // Wrapped, because awaiting a bare Drizzle query runs it.
      return { statement: isChannel(account) ? upsertChannel(db, account, credentials) : upsertAdAccount(db, account, credentials) }
    }),
  )
  await db.batch([closeSession(db, sessionId), ...statements.map(({ statement }) => statement)])

  const saved = picked.filter(isChannel)
  const keys = new Set(saved.map(keyOf))
  const rows = await db.select().from(channels).where(inList(channels.externalId, saved.map((account) => account.externalId)))
  return rows.filter((row) => keys.has(keyOf(row))).map(toChannel)
}

// ------------------------------------------------------------- credentials

/**
 * Stand-in for `freshCredentials` in publish/credentials.ts, with the same
 * shape: the channel's credentials, renewed first when they are close to
 * running out. Throws PlatformError `auth` when the person has to reconnect.
 */
export async function freshCredentials(env: Env, db: Db, channel: ChannelRow, adapter: PlatformAdapter<unknown>): Promise<unknown> {
  if (!channel.credentials) throw new PlatformError('auth', 'There is no saved sign-in for this account. Reconnect it.')
  const context = channelContext(channel)
  const credentials = await decryptJson<unknown>(channel.credentials, env.ENCRYPTION_KEY, context)
  const now = Date.now()
  if (!adapter.refresh || channel.tokenExpiresAt === null || channel.tokenExpiresAt - now > (adapter.refreshWithinMs ?? 0)) return credentials

  const [locked] = await db
    .update(channels)
    .set({ refreshLockedUntil: now + 60_000 })
    .where(and(eq(channels.id, channel.id), lt(channels.refreshLockedUntil, now)))
    .returning({ id: channels.id })
  if (!locked) throw new PlatformError('unavailable', 'This sign-in is being renewed right now. Try again in a minute.', { retryable: true })

  // Only over the credentials that were read, so a disconnect or reconnect in the meantime wins.
  const ifUnchanged = and(eq(channels.id, channel.id), eq(channels.credentials, channel.credentials))
  try {
    const renewed = await adapter.refresh({ env, fetch: plainFetch, credentials })
    await db
      .update(channels)
      .set({
        credentials: await encryptJson(renewed.credentials, env.ENCRYPTION_KEY, context),
        tokenExpiresAt: renewed.tokenExpiresAt,
        refreshLockedUntil: 0,
        updatedAt: Date.now(),
      })
      .where(ifUnchanged)
    return renewed.credentials
  } catch (error) {
    await db.update(channels).set({ refreshLockedUntil: 0 }).where(ifUnchanged)
    throw error
  }
}
