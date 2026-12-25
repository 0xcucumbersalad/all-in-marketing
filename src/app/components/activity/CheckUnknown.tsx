import { type FormEvent, useState } from 'react'
import type { ActivityItem } from '@shared/contract'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/field'
import type { useTargetAction } from './data'
import { accountUrl, LiveLink, platformName } from './links'

const isHttps = (value: string) => URL.canParse(value) && new URL(value).protocol === 'https:'

/** The one case where the app cannot know, and guessing could post twice. The person looks, then says. */
export function CheckUnknown({ item: { target, channel }, action }: { item: ActivityItem; action: ReturnType<typeof useTargetAction> }) {
  const [url, setUrl] = useState('')
  const [badUrl, setBadUrl] = useState(false)
  const connected = channel.status === 'active'

  const found = (event: FormEvent) => {
    event.preventDefault()
    const link = url.trim()
    setBadUrl(link !== '' && !isHttps(link))
    if (link === '' || isHttps(link)) action.run({ kind: 'found', url: link || undefined })
  }
  return (
    <section aria-label="Check whether it was posted" className="flex w-full flex-col items-start gap-4">
      <div className="max-w-prose">
        <h3 className="text-lg font-semibold text-plum">This may already be live</h3>
        <p className="mt-1 break-words">{target.errorMessage ?? `The connection to ${platformName(channel)} dropped while the post was being sent.`}</p>
        <p className="mt-1 font-semibold">Sending it again could post it twice, so look at the account first.</p>
      </div>
      <Button variant="primary" asChild>
        <LiveLink href={accountUrl(channel)}>{channel.isDemo ? 'Look in the demo feed' : `Look at the account on ${platformName(channel)}`}</LiveLink>
      </Button>
      <div className="grid w-full gap-x-8 gap-y-6 border-t border-line pt-4 sm:grid-cols-2">
        <form onSubmit={found} noValidate className="flex flex-col items-start gap-3">
          <div>
            <h4 className="font-semibold">If you can see it</h4>
            <p className="text-muted">It is marked as published. Nothing is sent.</p>
          </div>
          <Field label="Link to the post (optional)" error={badUrl ? 'Paste the full link, starting with https://' : null} className="w-full">
            <Input type="url" inputMode="url" placeholder="https://" value={url} onChange={(event) => setUrl(event.target.value)} />
          </Field>
          <Button type="submit" busy={action.busy === 'found'} disabled={action.busy !== null}>
            It's there
          </Button>
        </form>
        <div className="flex flex-col items-start gap-3">
          <div>
            <h4 className="font-semibold">If you cannot</h4>
            <p className="text-muted">
              {connected ? 'It is sent once more, right away.' : 'It is marked as not published. To send it again, the account has to be reconnected.'}
            </p>
          </div>
          <Button
            busy={action.busy === 'resend' || action.busy === 'not_found'}
            disabled={action.busy !== null}
            onClick={() => action.run({ kind: connected ? 'resend' : 'not_found' })}
          >
            {connected ? "It's not there, send again" : "It's not there"}
          </Button>
        </div>
      </div>
    </section>
  )
}
