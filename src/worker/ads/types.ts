import type { AdAudience } from '../../shared/contract'

/** What the person asked for. */
export interface AdSpec {
  /** Our own id. Also keys each create request, so a repeat cannot make a second one. */
  id: string
  name: string
  dailyBudget: number
  startAt: number
  endAt: number
  audience: AdAudience
}

/**
 * How Meta is made to stop at the total the person agrees to. A daily budget
 * alone does not do that: Meta may spend 75% more on a good day.
 *
 * daily     a daily budget, plus a spending cap on the campaign
 * lifetime  one budget for the whole run, for totals under Meta's smallest cap
 */
export type SpendPlan = { kind: 'daily'; daily: number; cap: number } | { kind: 'lifetime'; total: number }

export type RunStatus = 'ACTIVE' | 'PAUSED'

/** What Meta says an ad is doing. `note` is for the person, when something is in the way. */
export interface Delivery {
  state: 'active' | 'paused' | 'rejected' | 'removed'
  note: string | null
}

/** Everything the ad routes need from Meta. Demo accounts get one that calls nobody. */
export interface AdsClient {
  /** Refuses an account or budget Meta would not run, before anything is made. */
  plan(spec: AdSpec): Promise<SpendPlan>
  /** Each of these makes one paused object and returns its id. */
  createCampaign(spec: AdSpec, plan: SpendPlan): Promise<string>
  createAdSet(spec: AdSpec, plan: SpendPlan, campaignId: string): Promise<string>
  createCreative(spec: AdSpec, facebookPostId: string): Promise<string>
  createAd(spec: AdSpec, adSetId: string, creativeId: string): Promise<string>
  /** Whether the budget and end date at Meta are still the ones we set. */
  isUnchanged(spec: AdSpec, adSetId: string): Promise<boolean>
  setStatus(id: string, status: RunStatus): Promise<void>
  /** Deletes a campaign with everything in it. */
  removeCampaign(campaignId: string): Promise<void>
  /** Whether a campaign was deleted or archived at Meta, and so cannot run. */
  isRemoved(campaignId: string): Promise<boolean>
  delivery(externalAdId: string): Promise<Delivery>
}
