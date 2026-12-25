// Ad budgets are whole numbers of the unit Meta counts in, which is not always
// the one ISO 4217 names: a Taiwan dollar has cents, but Meta takes whole
// dollars. Reading one as the other spends 100 times too much, so everything
// that reads, shows or sends an amount goes through here.
// https://developers.facebook.com/documentation/ads-commerce/marketing-api/currencies

const WHOLE_UNITS = new Set('CLP COP CRC HUF IDR ISK JPY KRW PYG TWD VND'.split(' '))
const HUNDREDTHS = new Set(
  (
    'AED ARS AUD BDT BGN BHD BOB BRL CAD CHF CNY CZK DKK DZD EGP EUR GBP GTQ HKD HNL HRK ILS INR JOD KES LTL LVL MOP MXN MYR ' +
    'NGN NIO NOK NZD PEN PHP PKR PLN QAR RON RSD RUB SAR SEK SGD SKK THB TRY UAH USD UYU VEF VES ZAR'
  ).split(' '),
)

/** Decimals in Meta's unit for a currency, or null when Meta does not list it. */
export const metaDigits = (currency: string): 0 | 2 | null => (WHOLE_UNITS.has(currency) ? 0 : HUNDREDTHS.has(currency) ? 2 : null)

/** `amount` is in Meta's unit for the currency. */
export function formatMoney(amount: number, currency: string): string {
  const digits = metaDigits(currency) ?? 2
  return new Intl.NumberFormat('en', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount / 10 ** digits)
}
