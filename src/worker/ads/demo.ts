import { metaDigits } from '../../shared/money'
import { assertMinimum } from './meta'
import type { AdsClient } from './types'

/** Stands in for Meta on demo ad accounts. Calls nobody and spends nothing. */
export function demoAdsClient(account: { currency: string }): AdsClient {
  return {
    async plan(spec) {
      assertMinimum(spec.dailyBudget, 10 ** (metaDigits(account.currency) ?? 2), account.currency)
      return { kind: 'daily', daily: spec.dailyBudget, cap: 0 }
    },
    createCampaign: async (spec) => `demo-campaign-${spec.id}`,
    createAdSet: async (spec) => `demo-adset-${spec.id}`,
    createCreative: async (spec) => `demo-creative-${spec.id}`,
    createAd: async (spec) => `demo-ad-${spec.id}`,
    isUnchanged: async () => true,
    setStatus: async () => {},
    removeCampaign: async () => {},
    isRemoved: async () => false,
    delivery: async () => ({ state: 'active', note: null }),
  }
}
