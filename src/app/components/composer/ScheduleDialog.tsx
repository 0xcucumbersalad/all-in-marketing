import { type FormEvent, type ReactNode, useState } from 'react'
import { messageOf } from '@/lib/api'
import { fromLocalInput, timeZoneName, toLocalInput } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/field'
import { Dialog } from '@/components/ui/overlay'
import { quickPicks } from './times'

/** Picks a date and time. Mount it when it opens, so it starts from the right time. */
export function ScheduleDialog({
  title,
  action,
  startAt,
  onClose,
  onSubmit,
  children,
}: {
  title: string
  action: string
  startAt: number
  onClose: () => void
  /** Rejects with the reason when it did not work, which is shown here. */
  onSubmit: (at: number) => Promise<void>
  children?: ReactNode
}) {
  const [now] = useState(() => new Date())
  const [value, setValue] = useState(() => toLocalInput(startAt))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const change = (next: string) => {
    setValue(next)
    setError(null)
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const at = fromLocalInput(value, startAt)
    if (Number.isNaN(at)) return setError('Pick a date and a time.')
    if (at <= Date.now()) return setError('That time has passed. Pick a later one.')
    setBusy(true)
    try {
      await onSubmit(at)
    } catch (reason) {
      setError(messageOf(reason))
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={title}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form="schedule" variant="primary" busy={busy}>
            {action}
          </Button>
        </>
      }
    >
      <form id="schedule" noValidate onSubmit={submit} className="flex flex-col gap-4">
        <div role="group" aria-label="Suggested times" className="flex flex-col">
          {quickPicks(now).map((pick) => (
            <button
              key={pick.at}
              type="button"
              aria-pressed={value === toLocalInput(pick.at)}
              onClick={() => change(toLocalInput(pick.at))}
              className="flex h-10 items-center border-b border-line px-2 text-left hover:bg-sunken aria-pressed:bg-ink aria-pressed:font-semibold aria-pressed:text-white pointer-coarse:h-12"
            >
              {pick.label}
            </button>
          ))}
        </div>
        <Field label="Date and time" error={error} hint={`Your time zone: ${timeZoneName()}.`}>
          <Input type="datetime-local" value={value} min={toLocalInput(now)} onChange={(event) => change(event.target.value)} />
        </Field>
        {children}
      </form>
    </Dialog>
  )
}
