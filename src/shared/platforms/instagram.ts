import { countCodePoints, findHashtags } from '../text'
import type { Issue, PlatformRules } from './types'

export const instagram: PlatformRules = {
  id: 'instagram',
  name: 'Instagram',
  maxChars: 2_200,
  countChars: countCodePoints,
  media: {
    maxImages: 10,
    maxVideos: 10,
    canMix: true,
    required: true,
    imageMimes: ['image/jpeg'],
    maxImageBytes: 8_000_000,
    videoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 300_000_000,
    maxVideoMs: 15 * 60_000,
  },
  extraIssues({ text, media }) {
    const issues: Issue[] = []
    if (media.length > 10) issues.push({ level: 'error', message: 'Instagram allows 10 items in a carousel.' })
    if (findHashtags(text).length > 30) issues.push({ level: 'error', message: 'Instagram allows 30 hashtags.' })
    for (const item of media) {
      if (item.kind !== 'image' || !item.width || !item.height) continue
      const ratio = item.width / item.height
      if (ratio < 0.8 - 0.005 || ratio > 1.91 + 0.005) {
        issues.push({
          level: 'error',
          message: `${item.filename} is too ${ratio < 1 ? 'tall' : 'wide'} for an Instagram feed post. Use a shape between 4:5 and 1.91:1.`,
        })
      }
    }
    return issues
  },
}
