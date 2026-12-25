// Money for ads. The smallest unit here is Meta's, not the one Intl reports:
// Meta counts Taiwan dollars and forint in whole units, and Bahraini dinar in
// hundredths, while Intl's answer differs by currency and by browser. Using
// Intl's would set some budgets a hundred times too high.
// https://developers.facebook.com/docs/marketing-api/currencies
const WHOLE_UNITS = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND'])

/** The largest daily budget the API accepts, in the smallest unit. */
const MAX_DAILY = 100_000_000

/** The only place that decides decimals: parsing and formatting both ask here. */
export const currencyDigits = (currency: string): 0 | 2 => (WHOLE_UNITS.has(currency) ? 0 : 2)

/** 8400 in USD is $84.00, 8400 in JPY is ¥8,400. */
export function formatAmount(minor: number, currency: string): string {
  const digits = currencyDigits(currency)
  return new Intl.NumberFormat('en', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(minor / 10 ** digits)
}

/** An amount as someone would type it, to fill a field: 12.00 or 1200. */
export const amountText = (minor: number, currency: string) => (minor / 10 ** currencyDigits(currency)).toFixed(currencyDigits(currency))

/** US dollars, Japanese yen. */
export function currencyName(currency: string): string {
  const parts = new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'name' }).formatToParts(2)
  return parts.find((part) => part.type === 'currency')?.value ?? currency
}

export function currencySymbol(currency: string): string {
  const parts = new Intl.NumberFormat('en', { style: 'currency', currency }).formatToParts(1)
  return parts.find((part) => part.type === 'currency')?.value ?? currency
}

export type ParsedAmount = { minor: number; error?: undefined } | { minor?: undefined; error: string }

/**
 * Reads what people type: 12, 12.50, 1,200, $1,200.50, 12,50, 1 200.
 * Anything that could be read two ways, such as 1.200, is refused: guessing
 * wrong would change the budget a hundred or a thousand times over.
 */
export function parseAmount(text: string, currency: string): ParsedAmount {
  const typed = stripCurrency(text.normalize('NFKC').trim(), currency)
  if (!typed) return { error: 'Enter a daily budget.' }
  const number = splitNumber(typed.replace(/(?<=\d)[\s'’](?=\d{3}(?!\d))/g, ''))
  if (number === 'ambiguous') return { error: ambiguous(typed, currency) }
  if (!number) return { error: `Enter an amount, such as ${example(currency)}.` }

  const digits = currencyDigits(currency)
  if (number.fraction.length > digits) {
    return { error: digits === 0 ? `Budgets in ${currencyName(currency)} are whole numbers, such as ${example(currency)}.` : 'Use at most two decimals.' }
  }
  const minor = Number(number.whole + number.fraction.padEnd(digits, '0'))
  if (minor === 0) return { error: 'Enter an amount above zero.' }
  if (minor > MAX_DAILY) return { error: `The most you can set is ${formatAmount(MAX_DAILY, currency)} a day.` }
  return { minor }
}

const example = (currency: string) => (currencyDigits(currency) === 0 ? '1200' : '12 or 12.50')

function ambiguous(typed: string, currency: string): string {
  const joined = Number(typed.replace(/[.,]/, ''))
  return currencyDigits(currency) === 0 ? `Write ${joined} without the point.` : `“${typed}” can be read two ways. Write ${joined}, or use two decimals.`
}

function stripCurrency(text: string, currency: string): string {
  const narrow = new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
    .formatToParts(1)
    .find((part) => part.type === 'currency')?.value
  for (const mark of [currency, currencySymbol(currency), narrow ?? currency]) {
    if (text.toUpperCase().startsWith(mark.toUpperCase())) return text.slice(mark.length).trim()
    if (text.toUpperCase().endsWith(mark.toUpperCase())) return text.slice(0, -mark.length).trim()
  }
  return text
}

function splitNumber(text: string): { whole: string; fraction: string } | 'ambiguous' | null {
  const read = (pattern: RegExp) => {
    const match = pattern.exec(text)
    return match ? { whole: (match[1] ?? '').replace(/[.,]/g, '') || '0', fraction: match[2] ?? '' } : null
  }
  // 1.200 is 1200 to a German and 1.2 to an American. So is 0,500 the other way round.
  if (/^\d+\.\d{3}$/.test(text) || /^0+,\d{3}$/.test(text)) return 'ambiguous'
  return (
    read(/^(\d*)\.(\d+)$/) ?? // 12.50 and .50
    read(/^(\d+)[.,]?$/) ?? // 12, and 12. while still typing
    read(/^(\d+),(\d{1,2})$/) ?? // 12,50
    read(/^(\d{1,3}(?:,\d{2,3})*,\d{3})(?:\.(\d*))?$/) ?? // 1,200.50 and 1,00,000
    read(/^(\d{1,3}(?:\.\d{3})+),(\d{1,2})$/) ?? // 1.200,50
    read(/^(\d{1,3}(?:\.\d{3}){2,})$/) // 1.200.000
  )
}
