import { HttpError } from '../lib/http'

// Amounts are whole numbers of the unit Meta counts in, which is not always
// the one ISO 4217 names: a Taiwan dollar has cents, but Meta takes whole
// dollars. Reading one as the other spends 100 times too much.
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/currencies

const WHOLE_UNITS = new Set('CLP COP CRC HUF IDR ISK JPY KRW PYG TWD VND'.split(' '))
const HUNDREDTHS = new Set(
  (
    'AED ARS AUD BDT BGN BHD BOB BRL CAD CHF CNY CZK DKK DZD EGP EUR GBP GTQ HKD HNL HRK ILS INR JOD KES LTL LVL MOP MXN MYR ' +
    'NGN NIO NOK NZD PEN PHP PKR PLN QAR RON RSD RUB SAR SEK SGD SKK THB TRY UAH USD UYU VEF VES ZAR'
  ).split(' '),
)

/**
 * Currencies where `Intl`, which the app formats money with, does not count
 * decimals the way Meta does in some browser. Once `formatMoney` and the
 * budget field use `metaDigits`, this list can go.
 */
const COUNTED_DIFFERENTLY = new Set('BHD COP CRC HUF IDR JOD PKR RSD TWD'.split(' '))

/** Decimals in Meta's unit for a currency, or null when Meta does not list it. */
export const metaDigits = (currency: string): 0 | 2 | null => (WHOLE_UNITS.has(currency) ? 0 : HUNDREDTHS.has(currency) ? 2 : null)

/** For real ads. Refuses a currency in which the amount on screen might not be the amount Meta charges. */
export function assertCurrency(currency: string): void {
  if (metaDigits(currency) === null || COUNTED_DIFFERENTLY.has(currency)) {
    throw new HttpError(422, 'currency_unsupported', `Ads in ${currency} cannot be made here yet, because Meta counts that currency differently from this app. Create this ad in Meta Ads Manager.`)
  }
}

export function formatAmount(amount: number, currency: string): string {
  const digits = metaDigits(currency) ?? 2
  return new Intl.NumberFormat('en', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount / 10 ** digits)
}
