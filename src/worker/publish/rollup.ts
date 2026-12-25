import { sql } from 'drizzle-orm'
import type { Db } from '../db'
import { inList, schema } from '../db'

/** Sets posts' statuses from their targets. One statement, so two jobs finishing together cannot disagree. */
export const rollupPosts = (db: Db, postIds: readonly string[]) =>
  db
    .update(schema.posts)
    .set({
      // A post that is partly out can no longer be edited, so it is never `scheduled` again.
      status: sql`(
        SELECT CASE
          WHEN COUNT(*) = 0 THEN 'draft'
          WHEN SUM(t.status IN ('queued', 'publishing', 'waiting')) > 0 THEN 'publishing'
          WHEN SUM(t.status IN ('failed', 'unknown')) > 0 THEN 'attention'
          WHEN SUM(t.status = 'scheduled') > 0 AND SUM(t.status = 'published') > 0 THEN 'publishing'
          WHEN SUM(t.status = 'scheduled') > 0 THEN 'scheduled'
          WHEN SUM(t.status = 'draft') > 0 THEN 'draft'
          ELSE 'published'
        END
        FROM post_targets t WHERE t.post_id = ${schema.posts.id}
      )`,
      updatedAt: Date.now(),
    })
    .where(inList(schema.posts.id, postIds))

export const rollupPost = (db: Db, postId: string) => rollupPosts(db, [postId])
