import { bluesky } from './bluesky'
import { facebook } from './facebook'
import { instagram } from './instagram'
import { threads } from './threads'
import type { PlatformId, PlatformRules } from './types'
import { x } from './x'

export * from './types'

export const PLATFORMS: Record<PlatformId, PlatformRules> = { x, bluesky, facebook, instagram, threads }
