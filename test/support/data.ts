import type { TargetStatus } from '../../src/shared/contract'
import type { PlatformId } from '../../src/shared/platforms'
import { type Db, schema } from '../../src/worker/db'
import { encryptJson } from '../../src/worker/lib/crypto'
import { newId } from '../../src/worker/lib/ids'
import { rollupPost } from '../../src/worker/publish/rollup'

type ChannelRow = typeof schema.channels.$inferSelect
type TargetRow = typeof schema.postTargets.$inferSelect

/** Adds a connected account. `credentials` is stored encrypted, as the connect flow does. */
export async function addChannel(
  env: Env,
  db: Db,
  { credentials = { token: 'token-1' }, ...values }: Partial<Omit<ChannelRow, 'credentials'>> & { credentials?: unknown } = {},
): Promise<ChannelRow> {
  const id = values.id ?? newId()
  const platform: PlatformId = values.platform ?? 'x'
  const externalId = values.externalId ?? `ext-${id}`
  const [row] = await db
    .insert(schema.channels)
    .values({
      id,
      platform,
      externalId,
      handle: '@shop',
      displayName: 'Shop',
      credentials: credentials === null ? null : await encryptJson(credentials, env.ENCRYPTION_KEY, `channel:${platform}:${externalId}`),
      createdAt: 1,
      updatedAt: 1,
      ...values,
    })
    .returning()
  return row!
}

/** Adds a post with one target per channel, all in the same state. */
export async function addPost(
  db: Db,
  channelIds: string[],
  { body = 'Hello', scheduledAt = null, ...target }: Partial<TargetRow> & { body?: string; scheduledAt?: number | null; status: TargetStatus },
): Promise<{ postId: string; targetIds: string[] }> {
  const postId = newId()
  await db.insert(schema.posts).values({ id: postId, body, scheduledAt, createdAt: 1, updatedAt: 1 })
  const targetIds: string[] = []
  for (const channelId of channelIds) {
    const id = newId()
    await db.insert(schema.postTargets).values({ nextRunAt: scheduledAt, updatedAt: 1, ...target, id, postId, channelId })
    targetIds.push(id)
  }
  await rollupPost(db, postId)
  return { postId, targetIds }
}
