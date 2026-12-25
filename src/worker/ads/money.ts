import { metaDigits } from '../../shared/money'
import { HttpError } from '../lib/http'

/** For real ads. Without Meta's own unit for a currency, the amount on screen might not be the amount Meta charges. */
export function assertCurrency(currency: string): void {
  if (metaDigits(currency) !== null) return
  throw new HttpError(422, 'currency_unsupported', `Ads in ${currency} cannot be made here, because Meta does not say how it counts that currency. Create this ad in Meta Ads Manager.`)
}
