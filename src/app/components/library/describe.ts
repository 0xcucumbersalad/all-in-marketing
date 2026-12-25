import type { Media, MediaKind } from '@shared/contract'

// Words for media, shared by the library and the picker.

export const kindName: Record<MediaKind, string> = { image: 'Image', video: 'Video' }

export const countOf = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export const usageText = (media: Media) => (media.usedIn === 0 ? 'Unused' : `In ${countOf(media.usedIn, 'post')}`)

/** 0:32, or 1:04:09 */
export function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  const tail = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${tail}` : `${m}:${tail}`
}

const NAMED_SHAPES: [string, number][] = [
  ['1:1', 1],
  ['4:5', 4 / 5],
  ['3:4', 3 / 4],
  ['2:3', 2 / 3],
  ['9:16', 9 / 16],
  ['5:4', 5 / 4],
  ['4:3', 4 / 3],
  ['3:2', 3 / 2],
  ['16:9', 16 / 9],
  ['1.91:1', 1.91],
]

/** The shape in the terms platforms state their limits in. */
export function shapeName(width: number, height: number): string {
  const ratio = width / height
  const named = NAMED_SHAPES.find(([, value]) => Math.abs(ratio / value - 1) < 0.01)
  if (named) return named[0]
  return ratio >= 1 ? `${ratio.toFixed(2)}:1` : `1:${(1 / ratio).toFixed(2)}`
}
