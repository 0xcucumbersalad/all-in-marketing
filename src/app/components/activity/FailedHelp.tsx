import { PenLine, RotateCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import type { ActivityItem } from '@shared/contract'
import { Button } from '@/components/ui/button'
import type { useTargetAction } from './data'
import { FixText } from './FixText'

/** The platform turned the content down, so the same text again gets the same answer. */
const NEEDS_NEW_TEXT = new Set(['rejected', 'duplicate', 'not_publishable'])

export function FailedHelp({ item, action }: { item: ActivityItem; action: ReturnType<typeof useTargetAction> }) {
  const { target, channel } = item
  const [fixing, setFixing] = useState(false)
  const [canceled, setCanceled] = useState(false)
  const fixFirst = NEEDS_NEW_TEXT.has(target.errorCode ?? '')
  const fix = () => {
    action.clearError()
    setFixing(true)
  }
  const cancel = () => {
    setFixing(false)
    // Hands the keyboard back to the button that opened the form.
    setCanceled(true)
  }
  const fixButton = (
    <Button key="fix" variant={fixFirst ? 'primary' : 'secondary'} icon={PenLine} disabled={action.busy !== null} autoFocus={canceled} onClick={fix}>
      Fix the text
    </Button>
  )
  const retryButton = (
    <Button key="retry" variant={fixFirst ? 'secondary' : 'primary'} icon={RotateCw} busy={action.busy === 'retry'} onClick={() => action.run({ kind: 'retry' })}>
      Try again
    </Button>
  )
  return (
    <section aria-label="What went wrong" className="flex w-full flex-col items-start gap-3">
      <p className="max-w-prose font-semibold break-words text-brick-deep">{target.errorMessage ?? 'It was not sent, and no reason was given.'}</p>
      {channel.status !== 'active' ? (
        <>
          <p className="max-w-prose">
            {channel.status === 'needs_reconnect'
              ? `${channel.handle} has to be reconnected before anything can be sent. Come back here afterwards to try again.`
              : `${channel.handle} is no longer connected. Connect it again to send this.`}
          </p>
          <Button variant="primary" asChild>
            <Link to="/accounts">{channel.status === 'needs_reconnect' ? 'Reconnect in Accounts' : 'Connect in Accounts'}</Link>
          </Button>
        </>
      ) : fixing ? (
        <FixText item={item} busy={action.busy !== null} onSave={(bodyOverride) => action.run({ kind: 'fix', bodyOverride })} onCancel={cancel} />
      ) : (
        <div className="flex flex-wrap gap-2">{fixFirst ? [fixButton, retryButton] : [retryButton, fixButton]}</div>
      )}
    </section>
  )
}
