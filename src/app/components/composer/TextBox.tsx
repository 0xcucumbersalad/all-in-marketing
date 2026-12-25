import clsx from 'clsx'
import type { ReactNode } from 'react'
import { PlatformMark } from '@/components/platform'
import { PLATFORMS, type PlatformId } from '@shared/platforms'
import { fitsUntil } from './text'

const lettering = 'col-start-1 row-start-1 whitespace-pre-wrap wrap-anywhere px-3 py-2.5 text-lg pointer-coarse:text-lg'

/**
 * One text of the post. The strip on top always says whose text it is. A copy
 * of the text sits behind the textarea: it gives the box its height and marks
 * the part that does not fit.
 */
export function TextBox({
  id,
  label,
  value,
  onChange,
  onFocus,
  platforms,
  header,
  footer,
  placeholder,
  autoFocus,
  short,
}: {
  id: string
  /** Read by screen readers. The visible name is in `header`. */
  label: string
  value: string
  onChange: (value: string) => void
  onFocus?: () => void
  /** The platforms this text goes to, each with its own limit. */
  platforms: PlatformId[]
  header: ReactNode
  footer?: ReactNode
  placeholder?: string
  autoFocus?: boolean
  short?: boolean
}) {
  const fits = Math.min(value.length, ...platforms.map((platform) => fitsUntil(platform, value)))
  const over = platforms.filter((platform) => left(platform, value) < 0)
  const near = platforms.filter((platform) => left(platform, value) >= 0 && isNear(platform, value))
  const names = (list: PlatformId[]) => new Intl.ListFormat('en', { type: 'disjunction' }).format(list.map((platform) => PLATFORMS[platform].name))

  return (
    <div className="rounded-control border border-line-strong bg-surface has-[textarea:focus]:border-ink has-[textarea:focus]:outline-2 has-[textarea:focus]:outline-ink/80 has-[textarea:focus]:-outline-offset-1">
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 rounded-t-control border-b border-line bg-sunken px-3 py-1.5">{header}</div>
      <div className={clsx('grid', short ? 'min-h-20' : 'min-h-30')}>
        <div aria-hidden className={clsx(lettering, 'pointer-events-none text-transparent')}>
          {value.slice(0, fits)}
          {fits < value.length ? (
            <mark className="bg-brick-wash text-transparent underline decoration-brick decoration-2 underline-offset-3">{value.slice(fits)}</mark>
          ) : null}
          {'\n'}
        </div>
        <textarea
          id={id}
          aria-label={label}
          aria-describedby={`${id}-limits`}
          aria-invalid={over.length > 0 || undefined}
          value={value}
          placeholder={placeholder}
          autoFocus={autoFocus}
          spellCheck
          onChange={(event) => onChange(event.target.value)}
          onFocus={onFocus}
          className={clsx(lettering, 'resize-none overflow-hidden bg-transparent outline-none placeholder:text-muted/90')}
        />
      </div>
      {/* A text of its own sits right under the same message in its account's row. */}
      {over.length > 0 && !short ? <p className="px-3 pb-1 text-sm text-brick">The marked part does not fit on {names(over)}.</p> : null}
      <p role="status" className="sr-only">
        {over.length > 0 ? `Too long for ${names(over)}.` : near.length > 0 ? `Close to the limit on ${names(near)}.` : ''}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 pb-2">
        {footer}
        <p id={`${id}-limits`} className="ml-auto flex flex-wrap items-center justify-end gap-x-3.5 gap-y-1">
          <span className="sr-only">Characters left: </span>
          {platforms.map((platform) => (
            <Remaining key={platform} platform={platform} value={value} />
          ))}
        </p>
      </div>
    </div>
  )
}

const left = (platform: PlatformId, value: string) => PLATFORMS[platform].maxChars - PLATFORMS[platform].countChars(value)
const isNear = (platform: PlatformId, value: string) => left(platform, value) <= Math.min(40, PLATFORMS[platform].maxChars * 0.1)

function Remaining({ platform, value }: { platform: PlatformId; value: string }) {
  const count = left(platform, value)
  return (
    <span
      title={`${PLATFORMS[platform].name}: ${count < 0 ? `${-count} too many` : `${count.toLocaleString('en')} characters left`}`}
      className={clsx(
        'inline-flex items-center gap-1.5 text-sm',
        count < 0 ? 'rounded-slab bg-brick-wash px-1 font-semibold text-brick-deep' : isNear(platform, value) ? 'font-semibold text-ink' : 'text-muted',
      )}
    >
      <PlatformMark platform={platform} size={12} />
      {count.toLocaleString('en').replace('-', '\u2212')}
    </span>
  )
}
