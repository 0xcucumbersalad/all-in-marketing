import type { AdStatus, PostStatus, TargetStatus } from '@shared/contract'
import type { Tone } from '@/components/ui/feedback'

// One vocabulary for state, used on every screen.

export const targetTone: Record<TargetStatus, Tone> = {
  draft: 'neutral',
  scheduled: 'booked',
  queued: 'live',
  publishing: 'live',
  waiting: 'live',
  published: 'done',
  failed: 'failed',
  unknown: 'check',
}
export const targetLabel: Record<TargetStatus, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  queued: 'Up next',
  publishing: 'Publishing',
  waiting: 'Processing',
  published: 'Published',
  failed: 'Failed',
  unknown: 'Check this',
}

export const postTone: Record<PostStatus, Tone> = {
  draft: 'neutral',
  scheduled: 'booked',
  publishing: 'live',
  published: 'done',
  attention: 'failed',
}
export const postLabel: Record<PostStatus, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  publishing: 'Publishing',
  published: 'Published',
  attention: 'Needs attention',
}

export const adTone: Record<AdStatus, Tone> = {
  creating: 'live',
  paused: 'neutral',
  active: 'booked',
  ended: 'done',
  failed: 'failed',
}
export const adLabel: Record<AdStatus, string> = {
  creating: 'Creating',
  paused: 'Paused',
  active: 'Running',
  ended: 'Ended',
  failed: 'Failed',
}

/** Only these can be edited, moved or deleted. */
export const isEditable = (status: PostStatus) => status === 'draft' || status === 'scheduled'
