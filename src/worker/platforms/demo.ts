import { getDb, schema } from '../db'
import { newId } from '../lib/ids'
import { PlatformError } from './errors'
import type { PlatformAdapter } from './types'

/**
 * Stands in for any platform on demo accounts: posts land in `demo_feed`
 * instead of on the internet. Two words in the text rehearse what goes wrong:
 * `#fail` is refused, and `#timeout` loses the connection mid-send.
 */
export const demo: Pick<PlatformAdapter, 'publish' | 'mayHaveSent'> = {
  mayHaveSent: (state) => state.step === 'sending',
  async publish({ env, channel, text, media, state, saveState }) {
    const hasVideo = media.some((item) => item.kind === 'video')
    if (hasVideo && !state) {
      return { kind: 'pending', state: { step: 'processing' }, retryInSeconds: 5, message: 'Processing video.' }
    }
    if (/#fail\b/i.test(text)) {
      throw new PlatformError('rejected', 'Demo: the platform refused this post because it contains #fail. Edit the text, then retry.')
    }
    if (/#timeout\b/i.test(text)) {
      throw new PlatformError('connection_lost', 'Demo: the connection dropped while the post was being sent. It may be live.', {
        delivered: 'maybe',
      })
    }

    const id = newId()
    await saveState({ step: 'sending' })
    await getDb(env)
      .insert(schema.demoFeed)
      .values({
        id,
        channelId: channel.id,
        body: text,
        mediaKeys: media.map((item) => new URL(item.publicUrl).pathname.replace(/^\/m\//, '')),
        at: Date.now(),
      })
    return { kind: 'published', externalId: id, url: `/demo-feed#${id}` }
  },
}
