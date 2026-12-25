import { metaDigits } from '../../shared/money'
import { HttpError } from '../lib/http'

/**
 * Currencies where `Intl` does not count decimals the way Meta does in some
 * browser. This list can go once the budget field reads amounts with `metaDigits`.
 */
const COUNTED_DIFFERENTLY = new Set('BHD COP CRC HUF IDR JOD PKR RSD TWD'.split(' '))

/** For real ads. Refuses a currency in which the amount on screen might not be the amount Meta charges. */
export function assertCurrency(currency: string): void {
  if (metaDigits(currency) === null || COUNTED_DIFFERENTLY.has(currency)) {
    throw new HttpError(422, 'currency_unsupported', `Ads in ${currency} cannot be made here yet, because Meta counts that currency differently from this app. Create this ad in Meta Ads Manager.`)
  }
}
