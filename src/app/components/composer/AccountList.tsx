import clsx from 'clsx'
import { CircleAlert, TriangleAlert } from 'lucide-react'
import { type ReactNode, useId } from 'react'
import { Link } from 'react-router'
import type { Channel, TargetOptions } from '@shared/contract'
import { type Issue, PLATFORMS } from '@shared/platforms'
import { ChannelAvatar, DemoTag } from '@/components/platform'
import { Button } from '@/components/ui/button'
import { Tag } from '@/components/ui/feedback'
import { Checkbox, Select } from '@/components/ui/field'
import { type ChannelGroup, costOf, type Draft, type DraftTarget, formatUsd, groupChannels, textFor } from './draft'
import { TextBox } from './TextBox'

export interface AccountActions {
  pick: (channels: Channel[]) => void
  unpick: (channelIds: string[]) => void
  customise: (channelId: string) => void
  useShared: (channelId: string) => void
  writeOwn: (channelId: string, text: string) => void
  setOptions: (channelId: string, options: TargetOptions) => void
  onFocus: (channelId: string) => void
}

export const rowId = (channelId: string) => `account-${channelId}`
export const ownTextId = (channelId: string) => `text-${channelId}`

/** Every account on one list: whether it gets the post, its own text and options, and what is wrong. */
export function AccountList({ channels, draft, checks, actions }: { channels: Channel[]; draft: Draft; checks: Map<string, Issue[]>; actions: AccountActions }) {
  const gone = draft.targets.filter((target) => !channels.some((channel) => channel.id === target.channelId))
  return (
    <section aria-label="Accounts">
      <div className="flex items-baseline gap-2 border-b border-line pb-1.5">
        <h2 className="font-semibold">Accounts</h2>
        <p className="text-sm text-muted">{channels.length > 0 ? `${draft.targets.length} of ${channels.length + gone.length} get this post` : null}</p>
      </div>
      {channels.length === 0 ? (
        <p className="py-3 text-muted">
          No accounts are connected yet. You can write now and{' '}
          <Link to="/accounts" className="font-semibold text-ink underline underline-offset-2">
            connect an account
          </Link>{' '}
          before you schedule.
        </p>
      ) : null}
      {groupChannels(channels).map((group) => (
        <Group key={group.name ?? 'all'} group={group} draft={draft} checks={checks} actions={actions} />
      ))}
      {gone.map((target) => (
        <div key={target.channelId} id={rowId(target.channelId)} tabIndex={-1} className="border-b border-line py-2.5">
          <div className="flex items-center gap-3">
            <p className="flex-1 font-semibold">Disconnected account</p>
            <Button size="sm" onClick={() => actions.unpick([target.channelId])}>
              Take it off
            </Button>
          </div>
          <Issues issues={checks.get(target.channelId) ?? []} />
        </div>
      ))}
    </section>
  )
}

function Group({ group, draft, checks, actions }: { group: ChannelGroup; draft: Draft; checks: Map<string, Issue[]>; actions: AccountActions }) {
  const usable = group.channels.filter((channel) => channel.status === 'active')
  const isPicked = (channel: Channel) => draft.targets.some((target) => target.channelId === channel.id)
  const all = usable.length > 0 && usable.every(isPicked)
  return (
    <div role="group" aria-label={group.name ?? undefined}>
      {group.name ? (
        <div className="flex min-h-8 items-center gap-3 pt-2 pb-1">
          <h3 className="flex-1 text-sm text-muted">{group.name}</h3>
          {usable.length > 1 ? (
            <Button size="sm" variant="ghost" className="-mr-2.5" aria-label={`${all ? 'Clear' : 'Pick'} all ${group.name}`} onClick={() => (all ? actions.unpick(group.channels.map((channel) => channel.id)) : actions.pick(usable))}>
              {all ? 'Clear all' : 'Pick all'}
            </Button>
          ) : null}
        </div>
      ) : null}
      {group.channels.map((channel) => (
        <AccountRow
          key={channel.id}
          channel={channel}
          // The heading already says the name, so the row leads with the platform.
          byPlatform={group.sameName}
          target={draft.targets.find((target) => target.channelId === channel.id)}
          draft={draft}
          issues={checks.get(channel.id) ?? []}
          actions={actions}
        />
      ))}
    </div>
  )
}

function AccountRow({
  channel,
  byPlatform,
  target,
  draft,
  issues,
  actions,
}: {
  channel: Channel
  byPlatform: boolean
  target: DraftTarget | undefined
  draft: Draft
  issues: Issue[]
  actions: AccountActions
}) {
  const id = useId()
  const { name } = PLATFORMS[channel.platform]
  const broken = channel.status !== 'active'
  return (
    <div id={rowId(channel.id)} tabIndex={-1} className="border-b border-line py-1.5 outline-offset-0">
      <div className="flex min-h-8 items-center gap-3">
        <Checkbox
          id={id}
          checked={Boolean(target)}
          disabled={broken && !target}
          className="disabled:border-line disabled:bg-sunken"
          onCheckedChange={(checked) => (checked === true ? actions.pick([channel]) : actions.unpick([channel.id]))}
        />
        <label htmlFor={id} className={clsx('min-w-0 flex-1', broken && !target && 'cursor-not-allowed')}>
          <span className="flex min-w-0 items-center gap-2.5">
            {/* The mark on the picture names the platform, which these rows already say in words. */}
            <span aria-hidden={byPlatform} className={clsx('flex shrink-0', !target && 'opacity-60')}>
              <ChannelAvatar channel={channel} size={26} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col leading-tight sm:flex-row sm:items-baseline sm:gap-2">
              <span className={clsx('flex min-w-0 items-center gap-1.5 sm:shrink-0', target && 'font-semibold')}>
                <span className="truncate">{byPlatform ? name : channel.displayName}</span>
                {channel.isDemo ? <DemoTag /> : null}
              </span>
              <span className="truncate text-sm text-muted">{channel.handle}</span>
            </span>
          </span>
        </label>
        {broken ? (
          <>
            {/* On the post, the problem is spelled out below. */}
            {target ? null : <Tag tone="failed">Needs reconnecting</Tag>}
            <Button size="sm" asChild>
              <Link to="/accounts">Reconnect</Link>
            </Button>
          </>
        ) : target && target.bodyOverride === null ? (
          <Button size="sm" aria-label={`Customise for ${name}, ${channel.handle}`} onClick={() => actions.customise(channel.id)}>
            <span>
              Customise<span className="max-sm:hidden"> for {name}</span>
            </span>
          </Button>
        ) : null}
      </div>
      {broken && channel.statusReason ? <p className="pt-1 pl-7.5 text-sm text-muted">{channel.statusReason}</p> : null}
      {target ? (
        <div className="flex flex-col gap-1 pl-7.5 empty:hidden max-sm:pl-0">
          <Issues issues={issues} />
          {target.bodyOverride !== null ? <OwnText channel={channel} text={target.bodyOverride} shared={draft.body} actions={actions} /> : null}
          <Options channel={channel} target={target} draft={draft} onChange={(options) => actions.setOptions(channel.id, { ...target.options, ...options })} />
          <CostLine channel={channel} text={textFor(draft, target)} />
        </div>
      ) : null}
    </div>
  )
}

function OwnText({ channel, text, shared, actions }: { channel: Channel; text: string; shared: string; actions: AccountActions }) {
  const { name } = PLATFORMS[channel.platform]
  return (
    <div className="mt-1.5">
      <TextBox
        id={ownTextId(channel.id)}
        label={`Text only for ${name}, ${channel.handle}`}
        value={text}
        onChange={(value) => actions.writeOwn(channel.id, value)}
        onFocus={() => actions.onFocus(channel.id)}
        platforms={[channel.platform]}
        short
        header={
          <>
            <p className="flex min-w-0 flex-1 flex-wrap gap-x-2">
              <span className="font-semibold">Only for {name}</span>
              <span className="text-muted">{text === shared ? 'Same as the shared text so far' : 'Differs from the shared text'}</span>
            </p>
            <Button size="sm" onClick={() => actions.useShared(channel.id)}>
              Use shared text
            </Button>
          </>
        }
      />
    </div>
  )
}

function Issues({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) return null
  const sorted = issues.toSorted((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1))
  return (
    <ul className="flex flex-col gap-0.5 pt-1.5">
      {sorted.map(({ level, message }) => (
        <li key={message} className={clsx('flex items-start gap-1.5 text-sm', level === 'error' ? 'text-brick' : 'text-plum')}>
          {level === 'error' ? <CircleAlert size={14} aria-label="Problem:" className="mt-0.5 shrink-0" /> : <TriangleAlert size={14} aria-label="Worth checking:" className="mt-0.5 shrink-0" />}
          {message}
        </li>
      ))}
    </ul>
  )
}

// ----------------------------------------------------------------- options

const LANGUAGES = ['en', 'es', 'pt', 'fr', 'de', 'it', 'nl', 'pl', 'sv', 'da', 'fi', 'tr', 'uk', 'ru', 'ar', 'he', 'hi', 'id', 'vi', 'th', 'ja', 'ko', 'zh']
const languageNames = new Intl.DisplayNames('en', { type: 'language' })

function languageName(code: string): string {
  try {
    return languageNames.of(code) ?? code
  } catch {
    return code
  }
}

function Options({ channel, target, draft, onChange }: { channel: Channel; target: DraftTarget; draft: Draft; onChange: (options: TargetOptions) => void }) {
  const { options } = target
  if (channel.platform === 'threads') {
    return (
      <Option label="Who can reply">
        <Select value={options.threadsReplyControl ?? 'everyone'} onChange={(event) => onChange({ threadsReplyControl: event.target.value as TargetOptions['threadsReplyControl'] })}>
          <option value="everyone">Everyone</option>
          <option value="accounts_you_follow">Accounts you follow</option>
          <option value="mentioned_only">Only people you mention</option>
        </Select>
      </Option>
    )
  }
  if (channel.platform === 'bluesky') {
    const current = options.blueskyLanguage
    const codes = current && !LANGUAGES.includes(current) ? [current, ...LANGUAGES] : LANGUAGES
    return (
      <Option label="Language of the post">
        <Select value={current ?? ''} onChange={(event) => onChange({ blueskyLanguage: event.target.value || undefined })}>
          <option value="">Not set</option>
          {codes.map((code) => (
            <option key={code} value={code}>
              {languageName(code)}
            </option>
          ))}
        </Select>
      </Option>
    )
  }
  const loneVideo = draft.media.length === 1 && draft.media[0]?.kind === 'video'
  if (channel.platform === 'instagram' && loneVideo) {
    return <ReelOption checked={options.instagramShareReelToFeed ?? true} onChange={(checked) => onChange({ instagramShareReelToFeed: checked })} />
  }
  return null
}

function Option({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-sm">
      <span className="text-muted">{label}</span>
      <span className="w-52 [&_select]:h-8 [&_select]:pointer-coarse:h-11">{children}</span>
    </label>
  )
}

function ReelOption({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId()
  return (
    <div className="flex items-center gap-2 pt-1 text-sm">
      <Checkbox id={id} checked={checked} onCheckedChange={(value) => onChange(value === true)} />
      <label htmlFor={id}>
        Also show the reel in the main feed <span className="text-muted">(a single video is always posted as a reel)</span>
      </label>
    </div>
  )
}

function CostLine({ channel, text }: { channel: Channel; text: string }) {
  const cost = costOf(channel.platform, text)
  if (!cost) return null
  return (
    <p className="pt-1 text-sm text-muted">
      {PLATFORMS[channel.platform].name} {channel.isDemo ? 'would charge' : 'charges'} <span className="font-semibold text-ink">{formatUsd(cost.usd)}</span> to send this
      {cost.link?.included ? `, because it has a link. Without one it is ${formatUsd(cost.link.otherwise)}.` : '.'}
      {cost.link && !cost.link.included ? ` With a link it is ${formatUsd(cost.link.otherwise)}.` : ''}
      {channel.isDemo ? ' Demo accounts are free.' : ''}
    </p>
  )
}
