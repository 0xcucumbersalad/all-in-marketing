import { PlatformError } from './errors'
import type { PlatformAdapter } from './types'

export const facebook: PlatformAdapter = {
  platform: 'facebook',
  async publish() {
    throw new PlatformError('internal', 'Not built yet.')
  },
}
