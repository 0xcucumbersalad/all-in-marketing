import type { PlatformId } from '../../shared/platforms'
import { bluesky } from './bluesky'
import { demo } from './demo'
import { facebook } from './facebook'
import { instagram } from './instagram'
import { threads } from './threads'
import type { PlatformAdapter } from './types'
import { x } from './x'

const adapters: Record<PlatformId, PlatformAdapter<any>> = { x, bluesky, facebook, instagram, threads }

export function getAdapter(channel: { platform: PlatformId; isDemo: boolean }): PlatformAdapter<any> {
  return channel.isDemo ? { ...demo, platform: channel.platform } : adapters[channel.platform]
}
