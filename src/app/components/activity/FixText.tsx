import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { type FormEvent, type KeyboardEvent, useMemo, useState } from 'react'
import type { ActivityItem, Post } from '@shared/contract'
import { PLATFORMS } from '@shared/platforms'
import { hasErrors, validateTarget } from '@shared/validate'
import { Button } from '@/components/ui/button'
import { ErrorNotice, Spinner } from '@/components/ui/feedback'
import { Field, Textarea } from '@/components/ui/field'
import { api, keys } from '@/lib/api'
import { platformName } from './links'

interface FixTextProps {
  item: ActivityItem
  busy: boolean
  /** `null` when the text is the post's shared text again. */
  onSave: (bodyOverride: string | null) => void
  onCancel: () => void
}

export function FixText(props: FixTextProps) {
  const { id } = props.item.post
  const post = useQuery({ queryKey: keys.post(id), queryFn: () => api.post(id) })
  if (post.data) return <FixForm {...props} post={post.data} />
  if (post.error) return <ErrorNotice error={post.error} onRetry={() => post.refetch()} className="w-full" />
  return (
    <p role="status" className="flex items-center gap-2 text-muted">
      <Spinner /> Loading the text
    </p>
  )
}

function FixForm({ item: { target, channel }, post, busy, onSave, onCancel }: FixTextProps & { post: Post }) {
  const [text, setText] = useState(target.bodyOverride ?? post.body)
  const rules = PLATFORMS[channel.platform]
  const issues = useMemo(
    () => validateTarget({ platform: channel.platform, text, media: post.media, options: target.options }),
    [channel.platform, text, post.media, target.options],
  )
  const left = rules.maxChars - rules.countChars(text)
  const blocked = busy || hasErrors(issues)

  const save = (event: FormEvent | KeyboardEvent) => {
    event.preventDefault()
    if (!blocked) onSave(text === post.body ? null : text)
  }
  return (
    <form onSubmit={save} className="flex w-full flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Field label={`Text for ${channel.handle} on ${platformName(channel)}`} hint="Only this account changes. The others keep their text.">
          <Textarea
            // Opened by pressing "Fix the text", so typing is the next thing.
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            onFocus={(event) => event.target.setSelectionRange(text.length, text.length)}
            onKeyDown={(event) => event.key === 'Enter' && (event.metaKey || event.ctrlKey) && save(event)}
            className="field-sizing-content max-h-96 min-h-28"
          />
        </Field>
        <p className={clsx('text-sm', left < 0 ? 'font-semibold text-brick' : 'text-muted')}>
          {left < 0 ? `${(-left).toLocaleString('en')} characters too many` : `${left.toLocaleString('en')} characters left`}
        </p>
        <ul aria-live="polite" className="text-sm">
          {issues.map((issue) => (
            <li key={issue.message} className={issue.level === 'error' ? 'text-brick' : 'text-marigold-deep'}>
              {issue.message}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={blocked}>
          Save and try again
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
