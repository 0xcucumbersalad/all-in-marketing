/** What travels through PUBLISH_QUEUE. The database holds everything else. */
export interface PublishMessage {
  targetId: string
}

/**
 * Claims every `scheduled` target due by `now` and hands each to the queue.
 * Pass `postId` to do this for one post only, as "Publish now" does.
 */
export async function dispatchDue(_env: Env, _now: number, _postId?: string): Promise<number> {
  throw new Error('Not built yet.')
}
