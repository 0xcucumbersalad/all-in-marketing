import { PlatformError } from './errors'
import type { PlatformAdapter } from './types'

export const bluesky: PlatformAdapter = {
  platform: 'bluesky',
  async publish() {
    throw new PlatformError('internal', 'Not built yet.')
  },
}
