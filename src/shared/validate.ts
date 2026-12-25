import type { DraftMedia, TargetOptions } from './contract'
import { PLATFORMS, type Issue, type PlatformId } from './platforms'

export interface TargetDraft {
  platform: PlatformId
  text: string
  media: DraftMedia[]
  options: TargetOptions
}

const plural = (n: number, word: string) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`
const megabytes = (bytes: number) => `${Math.round(bytes / 100_000) / 10} MB`

/** Everything that would stop, or might spoil, this post on this platform. */
export function validateTarget({ platform, text, media, options }: TargetDraft): Issue[] {
  const rules = PLATFORMS[platform]
  const limits = rules.media
  const issues: Issue[] = []
  const error = (message: string) => issues.push({ level: 'error', message })

  const over = rules.countChars(text) - rules.maxChars
  if (over > 0) error(`${plural(over, 'character')} over the ${rules.maxChars.toLocaleString('en')} that ${rules.name} allows.`)

  const instead = `or untick ${rules.name} and post there separately.`
  const images = media.filter((m) => m.kind === 'image')
  const videos = media.filter((m) => m.kind === 'video')

  if (media.length === 0) {
    if (limits.required) error(`${rules.name} needs an image or a video.`)
    else if (!text.trim()) error('Write something or add media.')
  }
  if (images.length > limits.maxImages) error(`${rules.name} allows ${plural(limits.maxImages, 'image')} in a post. Remove ${images.length - limits.maxImages}, ${instead}`)
  if (videos.length > limits.maxVideos) error(`${rules.name} allows ${plural(limits.maxVideos, 'video')} in a post. Remove ${videos.length - limits.maxVideos}, ${instead}`)
  if (images.length > 0 && videos.length > 0 && !limits.canMix) {
    error(`${rules.name} cannot mix images and video in one post. Keep one kind, ${instead}`)
  }

  for (const item of media) {
    const isImage = item.kind === 'image'
    const mimes = isImage ? limits.imageMimes : limits.videoMimes
    const maxBytes = isImage ? limits.maxImageBytes : limits.maxVideoBytes
    if (!item.ready) error(`${item.filename} is still uploading.`)
    if (!mimes.includes(item.mime)) {
      const format = item.mime === 'video/quicktime' ? 'MOV' : (item.mime.split('/')[1]?.toUpperCase() ?? item.mime)
      error(`${rules.name} does not accept ${format} files (${item.filename}).`)
    }
    if (item.bytes > maxBytes) {
      error(`${item.filename} is ${megabytes(item.bytes)}. ${rules.name} allows ${megabytes(maxBytes)}.`)
    }
    if (item.kind === 'video' && item.durationMs && item.durationMs > limits.maxVideoMs) {
      error(`${item.filename} is longer than ${rules.name} allows (${plural(Math.round(limits.maxVideoMs / 60_000), 'minute')}).`)
    }
  }

  return issues.concat(rules.extraIssues?.({ text, media, options }) ?? [])
}

export const hasErrors = (issues: Issue[]) => issues.some((issue) => issue.level === 'error')
