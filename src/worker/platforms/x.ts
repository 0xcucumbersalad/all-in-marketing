import { PlatformError } from './errors'
import type { PlatformAdapter } from './types'

export const x: PlatformAdapter = {
  platform: 'x',
  async publish() {
    throw new PlatformError('internal', 'Not built yet.')
  },
}
