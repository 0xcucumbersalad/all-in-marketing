/** Every ISO 3166-1 alpha-2 code. Intl can name them but cannot list them. */
export const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
  'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
  'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ')

/** Names people type that the official one does not contain. */
const ALSO: Record<string, string> = {
  AE: 'uae',
  CD: 'drc zaire',
  CI: 'ivory coast',
  CZ: 'czech republic',
  GB: 'uk britain england scotland wales',
  KR: 'republic of korea',
  MK: 'macedonia',
  NL: 'holland',
  PS: 'palestine',
  SZ: 'swaziland',
  TL: 'east timor',
  TR: 'turkey',
  US: 'usa america',
  VA: 'holy see',
}

const names = new Intl.DisplayNames(['en'], { type: 'region' })
export const countryName = (code: string) => names.of(code) ?? code

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\p{M}’']/gu, '')
    .toLowerCase()

const COUNTRIES = COUNTRY_CODES.map((code) => {
  const name = countryName(code)
  return { code, name, folded: fold(name), words: fold(`${name} ${ALSO[code] ?? ''}`).split(/[^a-z]+/) }
}).sort((a, b) => a.name.localeCompare(b.name, 'en'))

export interface Country {
  code: string
  name: string
}

/** Best match first: the code or a nickname, then names that start with the text, then the rest. */
export function searchCountries(query: string): Country[] {
  const text = fold(query.trim())
  if (!text) return COUNTRIES
  return COUNTRIES.map((country) => ({ country, rank: rankOf(country, text) }))
    .filter(({ rank }) => rank < NO_MATCH)
    .sort((a, b) => a.rank - b.rank)
    .map(({ country }) => country)
}

const NO_MATCH = 4
function rankOf({ code, folded, words }: (typeof COUNTRIES)[number], text: string): number {
  if (code.toLowerCase() === text || ALSO[code]?.split(' ').includes(text)) return 0
  if (folded.startsWith(text)) return 1
  if (words.some((_, index) => words.slice(index).join(' ').startsWith(text))) return 2
  return folded.includes(text) ? 3 : NO_MATCH
}
