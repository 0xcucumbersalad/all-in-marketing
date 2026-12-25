import type { PublishMessage } from './dispatch'

/** Queue handler: publishes one target per message. */
export async function consumePublishBatch(_batch: MessageBatch<PublishMessage>, _env: Env): Promise<void> {
  throw new Error('Not built yet.')
}
