const segmenter = new Intl.Segmenter()

export function countGraphemes(text: string): number {
  let total = 0
  for (const _ of segmenter.segment(text)) total++
  return total
}

export function countCodePoints(text: string): number {
  return [...text].length
}

export interface TextRange {
  value: string
  start: number
  end: number
}

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/giu

/** Links in the text, without punctuation that only ends the sentence around them. */
export function findUrls(text: string): TextRange[] {
  return Array.from(text.matchAll(URL_PATTERN), (match) => {
    let value = match[0].replace(/[.,;:!?…]+$/u, '')
    if (value.endsWith(')') && !value.includes('(')) value = value.slice(0, -1)
    return { value, start: match.index, end: match.index + value.length }
  })
}

const HASHTAG_PATTERN = /(?<=^|[\s(])#[\p{L}\p{M}\p{N}_]*\p{L}[\p{L}\p{M}\p{N}_]*/gu

export function findHashtags(text: string): TextRange[] {
  return Array.from(text.matchAll(HASHTAG_PATTERN), (match) => ({
    value: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }))
}
