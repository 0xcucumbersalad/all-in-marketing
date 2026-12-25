import type { Channel, ConnectProvider } from '@shared/contract'
import { PLATFORMS, type PlatformId } from '@shared/platforms'
import type { Tone } from '@/components/ui/feedback'
import { formatDay } from '@/lib/format'

export interface SignIn {
  id: ConnectProvider | 'bluesky'
  title: string
  platforms: PlatformId[]
  action: string
  about: string
  /** What the deployment needs before anyone can sign in. */
  secrets: [string, string] | null
}

export const SIGN_INS: SignIn[] = [
  {
    id: 'meta',
    title: 'Facebook and Instagram',
    platforms: ['facebook', 'instagram'],
    action: 'Connect with Meta',
    about: 'One sign-in covers your Pages, the Instagram professional accounts linked to them, and your ad accounts.',
    secrets: ['META_APP_ID', 'META_APP_SECRET'],
  },
  {
    id: 'x',
    title: 'X',
    platforms: ['x'],
    action: 'Connect X',
    about: 'Connects the account you are signed in to on x.com. For another one, switch there first.',
    secrets: ['X_CLIENT_ID', 'X_CLIENT_SECRET'],
  },
  { id: 'bluesky', title: 'Bluesky', platforms: ['bluesky'], action: 'Connect Bluesky', about: 'Uses an app password, so no keys to set up.', secrets: null },
  {
    id: 'threads',
    title: 'Threads',
    platforms: ['threads'],
    action: 'Connect Threads',
    about: 'Has its own sign-in, apart from Facebook and Instagram.',
    secrets: ['THREADS_APP_ID', 'THREADS_APP_SECRET'],
  },
]

/** By the codes in worker/connect/index.ts. */
export const connectErrorText: Record<string, string> = {
  cancelled: 'The sign-in was cancelled, so nothing was connected.',
  refused: 'The platform turned the sign-in down, so nothing was connected. If it happens again, compare the app’s settings there with docs/connecting-accounts.md.',
  signed_out: 'You were signed out of Runsheet before the platform sent you back. Nothing was connected, so connect again.',
  expired: 'That sign-in is no longer valid. Each one works once, for 15 minutes. Connect again.',
  other_browser: 'That sign-in was not started in this browser, or a newer one replaced it. Connect again, and finish in the same browser.',
  no_accounts:
    'The sign-in worked, but there was no account to post to. On Facebook you need to manage a Page, and Instagram needs a professional account linked to that Page. Allow both when Meta asks.',
  unavailable: 'The platform did not answer, so nothing was connected. Try again in a few minutes.',
  rate_limited: 'The platform is limiting how often we can ask, so nothing was connected. Wait 15 minutes, then try again.',
  billing: 'The platform says this app has run out of credit or reached its spending limit, so nothing was connected. Add credit in the platform’s developer console, then try again.',
  not_configured: 'This deployment has no app keys for that platform yet. The section below says which ones to add.',
  wrong_address: 'Platforms send you back to the address set as PUBLIC_URL, and this is a different one. Open Runsheet at that address and connect from there, or correct PUBLIC_URL.',
  failed: 'The sign-in could not be finished, so nothing was connected. Try again.',
}
export const connectErrorFallback = connectErrorText.failed!

/** The line under the name. A Facebook Page has no handle, only its name again. */
export const accountLine = (account: { platform: PlatformId; handle: string }) => (account.platform === 'facebook' ? 'Facebook Page' : account.handle)

const DAY = 86_400_000
const WARN_WITHIN = 7 * DAY
/** Their tokens last minutes or hours and are renewed whenever one is needed, so their end date means nothing to a person. */
const RENEWED_ON_USE: PlatformId[] = ['x', 'bluesky']

export interface SignInState {
  label: string
  /** Null for the normal state, which gets no colour. */
  tone: Tone | null
  detail: string | null
  /** Whether reconnecting is the thing to do now. */
  reconnect: boolean
}

export function signInState(channel: Channel, now = Date.now()): SignInState {
  const platform = PLATFORMS[channel.platform].name
  if (channel.status === 'needs_reconnect') {
    return { label: 'Needs reconnecting', tone: 'failed', detail: channel.statusReason ?? `${platform} no longer accepts the saved sign-in.`, reconnect: true }
  }
  const end = RENEWED_ON_USE.includes(channel.platform) ? null : channel.tokenExpiresAt
  if (end !== null && end <= now) {
    return { label: 'Sign-in ran out', tone: 'failed', detail: 'Posts to this account will fail until you reconnect it.', reconnect: true }
  }
  if (end !== null && end - now < WARN_WITHIN) {
    const days = Math.floor((end - now) / DAY)
    const left = days === 0 ? 'in less than a day' : days === 1 ? 'in 1 day' : `in ${days} days`
    return { label: `Sign-in runs out ${left}`, tone: 'check', detail: `Reconnect before ${formatDay(end)} so that posts keep going out.`, reconnect: true }
  }
  return { label: 'Connected', tone: null, detail: null, reconnect: false }
}
