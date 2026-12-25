import { app } from './app'
import { consumePublishBatch } from './publish/consumer'
import type { PublishMessage } from './publish/dispatch'
import { runScheduled } from './publish/scheduled'

export default {
  fetch: app.fetch,
  scheduled: (controller, env) => runScheduled(env, controller.scheduledTime),
  queue: (batch, env) => consumePublishBatch(batch, env),
} satisfies ExportedHandler<Env, PublishMessage>
