import { eq, sql } from 'drizzle-orm'
import type { Db } from '../db'
import { schema } from '../db'

/** Sets a post's status from its targets. One statement, so two jobs finishing together cannot disagree. */
export const rollupPost = (db: Db, postId: string) =>
  db
    .update(schema.posts)
    .set({
      status: sql`(
        SELECT CASE
          WHEN COUNT(*) = 0 THEN 'draft'
          WHEN SUM(t.status IN ('queued', 'publishing', 'waiting')) > 0 THEN 'publishing'
          WHEN SUM(t.status IN ('failed', 'unknown')) > 0 THEN 'attention'
          WHEN SUM(t.status = 'scheduled') > 0 THEN 'scheduled'
          WHEN SUM(t.status = 'draft') > 0 THEN 'draft'
          ELSE 'published'
        END
        FROM post_targets t WHERE t.post_id = ${postId}
      )`,
      updatedAt: Date.now(),
    })
    .where(eq(schema.posts.id, postId))
