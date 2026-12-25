import { adTotal } from '../../shared/contract'
import { HttpError } from '../lib/http'
import { type Graph, retryUnclear } from './graph'
import { formatMoney } from '../../shared/money'
import type { AdsClient, AdSpec, Delivery, SpendPlan } from './types'

// Requests to Meta's Marketing API. Everything is created with status PAUSED.
// https://developers.facebook.com/documentation/ads-commerce/marketing-api

const DAY_MS = 86_400_000
const seconds = (ms: number) => Math.floor(ms / 1000)

interface AccountNode {
  account_status?: number
  currency?: string
  /** Both in the unit Meta counts the currency in. */
  min_daily_budget?: number | string
  min_campaign_group_spend_cap?: number | string
}

/** Account states in which Meta runs no ads. */
const ACCOUNT_PROBLEMS: Record<number, string> = {
  2: 'Meta has disabled this ad account.',
  3: 'This ad account has an unpaid balance.',
  7: 'Meta is reviewing this ad account.',
  8: 'This ad account is waiting for a payment to go through.',
  100: 'This ad account is being closed.',
  101: 'This ad account is closed.',
}

export function metaAdsClient(graph: Graph, account: { externalId: string; currency: string }): AdsClient {
  const { externalId, currency } = account

  return {
    async plan(spec) {
      const node = await graph.get<AccountNode>(externalId, 'account_status,currency,min_daily_budget,min_campaign_group_spend_cap')
      const problem = ACCOUNT_PROBLEMS[node.account_status ?? 0]
      if (problem) throw new HttpError(422, 'ad_account_blocked', `${problem} Sort this out in Meta Ads Manager, then try again.`)
      if (node.currency !== currency) {
        throw new HttpError(409, 'currency_changed', `This ad account was connected in ${currency}, but Meta now has it in ${node.currency ?? 'another currency'}. Connect it again on the Accounts screen.`)
      }
      assertMinimum(spec.dailyBudget, Number(node.min_daily_budget ?? 0), currency)
      return planSpending(spec, Number(node.min_campaign_group_spend_cap ?? 0), Date.now())
    },

    createCampaign: (spec, plan) =>
      graph.create(
        `${externalId}/campaigns`,
        {
          name: spec.name,
          objective: 'OUTCOME_ENGAGEMENT',
          buying_type: 'AUCTION',
          special_ad_categories: [],
          // Required since v24 when the budget sits on the ad set.
          is_adset_budget_sharing_enabled: false,
          ...(plan.kind === 'daily' ? { spend_cap: plan.cap } : {}),
          status: 'PAUSED',
        },
        `${spec.id}-campaign`,
      ),

    createAdSet: (spec, plan, campaignId) =>
      graph.create(
        `${externalId}/adsets`,
        {
          name: spec.name,
          campaign_id: campaignId,
          ...(plan.kind === 'daily' ? { daily_budget: plan.daily } : { lifetime_budget: plan.total }),
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          billing_event: 'IMPRESSIONS',
          // Meta's mapping for post engagement. It takes no promoted_object.
          optimization_goal: 'POST_ENGAGEMENT',
          destination_type: 'ON_POST',
          targeting: {
            geo_locations: { countries: spec.audience.countries },
            age_min: spec.audience.ageMin,
            age_max: spec.audience.ageMax,
            publisher_platforms: ['facebook'],
            // Left out, this defaults to 1, which lets Meta go outside the ages chosen.
            targeting_automation: { advantage_audience: 0 },
          },
          // Without a start time it starts when it is switched on.
          ...(spec.startAt > Date.now() ? { start_time: seconds(spec.startAt) } : {}),
          end_time: seconds(spec.endAt),
          status: 'PAUSED',
        },
        `${spec.id}-adset`,
      ),

    createCreative: (spec, facebookPostId) =>
      graph.create(
        `${externalId}/adcreatives`,
        {
          name: spec.name,
          object_story_id: facebookPostId,
          // Left out, Meta may show the post in one unit with other advertisers.
          contextual_multi_ads: { enroll_status: 'OPT_OUT' },
        },
        `${spec.id}-creative`,
      ),

    createAd: (spec, adSetId, creativeId) =>
      graph.create(`${externalId}/ads`, { name: spec.name, adset_id: adSetId, creative: { creative_id: creativeId }, status: 'PAUSED' }, `${spec.id}-ad`),

    async isUnchanged(spec, adSetId) {
      const adSet = await graph.get<AdSetNode>(adSetId, 'daily_budget,lifetime_budget,end_time,campaign{spend_cap}')
      const total = adTotal(spec)
      const budgetHolds =
        Number(adSet.lifetime_budget ?? 0) === total ||
        (Number(adSet.daily_budget ?? 0) === spec.dailyBudget && Number(adSet.campaign?.spend_cap ?? 0) === total)
      return budgetHolds && seconds(Date.parse(adSet.end_time ?? '')) === seconds(spec.endAt)
    },

    // Only pausing is worth repeating: a start that got no answer is rolled back instead.
    setStatus: (id, status) => (status === 'PAUSED' ? retryUnclear(() => graph.update(id, { status })) : graph.update(id, { status })),
    removeCampaign: (campaignId) => retryUnclear(() => graph.remove(campaignId)),
    async isRemoved(campaignId) {
      const { status } = await graph.get<{ status?: string }>(campaignId, 'status')
      return status === 'DELETED' || status === 'ARCHIVED'
    },
    async delivery(externalAdId) {
      return readDelivery(await graph.get<AdNode>(externalAdId, 'status,effective_status,adset{status},campaign{status}', 6_000))
    },
  }
}

interface AdSetNode {
  daily_budget?: string
  lifetime_budget?: string
  end_time?: string
  campaign?: { spend_cap?: string }
}

export function assertMinimum(dailyBudget: number, minimum: number, currency: string): void {
  if (dailyBudget >= minimum) return
  throw new HttpError(422, 'budget_too_low', `Meta needs a budget of at least ${formatMoney(minimum, currency)} a day for this ad account. Raise the daily budget and try again.`)
}

/** `minimumCap` is the smallest campaign spending cap Meta allows in this account, about 100 US dollars. Zero when unknown. */
export function planSpending(spec: Pick<AdSpec, 'dailyBudget' | 'startAt' | 'endAt'>, minimumCap: number, now: number): SpendPlan {
  const total = adTotal(spec)
  // Meta takes daily budgets only for runs longer than 24 hours.
  const longEnough = spec.endAt - Math.max(spec.startAt, now) > DAY_MS
  return longEnough && minimumCap > 0 && total >= minimumCap ? { kind: 'daily', daily: spec.dailyBudget, cap: total } : { kind: 'lifetime', total }
}

interface AdNode {
  status?: string
  effective_status?: string
  adset?: { status?: string }
  campaign?: { status?: string }
}

const PROBLEMS: Record<string, string> = {
  PENDING_BILLING_INFO: 'Meta is waiting for a payment method. Add one to the ad account in Meta Ads Manager.',
  WITH_ISSUES: 'Meta reports a problem that stops this ad from being shown. Open it in Meta Ads Manager to see what is wrong.',
}

export function readDelivery(node: AdNode): Delivery {
  const levels = [node.status, node.adset?.status, node.campaign?.status]
  const effective = node.effective_status ?? ''
  if (levels.some((status) => status === 'DELETED' || status === 'ARCHIVED') || effective === 'DELETED' || effective === 'ARCHIVED') {
    return { state: 'removed', note: 'This ad was removed in Meta Ads Manager.' }
  }
  if (effective === 'DISAPPROVED') {
    return { state: 'rejected', note: 'Meta did not approve this ad, so it is not being shown. Open it in Meta Ads Manager to read why.' }
  }
  if (levels.some((status) => status === undefined)) throw new Error('Meta left out the status of the ad.')
  return { state: levels.every((status) => status === 'ACTIVE') ? 'active' : 'paused', note: PROBLEMS[effective] ?? null }
}
