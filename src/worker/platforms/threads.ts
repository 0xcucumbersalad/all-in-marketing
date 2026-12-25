import { PlatformError } from './errors'
import type { PlatformAdapter } from './types'

export const threads: PlatformAdapter = {
  platform: 'threads',
  async publish() {
    throw new PlatformError('internal', 'Not built yet.')
  },
}
