import type { TextRange } from '../text'
import { TLDS } from './x-tlds'

// X decides what is a link by its own rules: `shop.com` is one without any
// `https://`, and `https://intranet` is not. This follows twitter-text, the
// library X publishes for it. The shared `findUrls` is stricter and simpler.

const LATIN = 'a-z0-9\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F\\u1E00-\\u1EFF'
/** After `https://`, a name may use any script. */
const ANY = "[^\\s!'#%&()*+,\\\\\\-./:;<=>?@\\[\\]^_{|}~$\\uFEFF\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]"
const TLD = `(?:${TLDS.join('|')}|xn--[-0-9a-z]+)(?![0-9a-z@+\\-])`

const FULL_DOMAIN = `(?:${ANY}(?:(?:${ANY}|[_\\-]){0,61}${ANY})?\\.)*${ANY}(?:(?:${ANY}|-){0,61}${ANY})?\\.${TLD}`
const BARE_DOMAIN = `(?:[${LATIN}](?:[${LATIN}\\-]{0,61}[${LATIN}])?\\.)+${TLD}`

const PATH_CHAR = `[${LATIN}\\u0400-\\u04FF!*';:=+,.$/%#\\[\\]\\-\\u2013_~@|&]`
const PATH_PARENS = `\\((?:${PATH_CHAR}|\\(${PATH_CHAR}+\\))+\\)`
const PATH_END = `(?:[${LATIN}\\u0400-\\u04FF+\\-=_#/]|${PATH_PARENS})`
const PATH = `\\/(?:(?:${PATH_CHAR}|${PATH_PARENS})*${PATH_END})?`
const QUERY = `\\?[a-z0-9!?*'@();:&=+$/%#\\[\\]\\-_.,~|]*[a-z0-9\\-_&=#/]`

const LINK = new RegExp(
  `(?:(?<![a-z0-9@＠$#＃])https?:\\/\\/${FULL_DOMAIN}|(?<![a-z0-9@＠$#＃\\-_./])${BARE_DOMAIN})(?::[0-9]+)?(?:${PATH})?(?:${QUERY})?`,
  'giu',
)

export function findLinks(text: string): TextRange[] {
  return Array.from(text.matchAll(LINK), (match) => ({ value: match[0], start: match.index, end: match.index + match[0].length }))
}
