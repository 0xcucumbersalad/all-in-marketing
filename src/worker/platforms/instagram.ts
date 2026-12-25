import { PlatformError } from './errors'
import type { PlatformAdapter } from './types'

export const instagram: PlatformAdapter = {
  platform: 'instagram',
  async publish() {
    throw new PlatformError('internal', 'Not built yet.')
  },
}
