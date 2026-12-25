import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { canRetry } from '@/components/ui/feedback'
import { Dialog } from '@/components/ui/overlay'
import type { Blocker } from './draft'
import type { Backup } from './local'
import type { SessionState } from './session'
import { whenInSentence } from './times'

/** A strip above the post for something the person has to decide. */
export function Notice({ children, actions }: { children: ReactNode; actions: ReactNode }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-plum-wash px-4 py-2.5 text-plum sm:px-5">
      <p className="min-w-0 flex-1 basis-60">{children}</p>
      <span className="flex gap-2">{actions}</span>
    </div>
  )
}

export function StaleNotice({ onReload, onOverwrite }: { onReload: () => void; onOverwrite: () => void }) {
  return (
    <Notice
      actions={
        <>
          <Button size="sm" onClick={onReload}>
            Reload the other version
          </Button>
          <Button size="sm" onClick={onOverwrite}>
            Overwrite with mine
          </Button>
        </>
      }
    >
      This post was changed somewhere else, so your version is not saved. Reloading drops what you wrote here.
    </Notice>
  )
}

export function GoneNotice({ message, onOpen, onKeep }: { message: string; onOpen: () => void; onKeep: () => void }) {
  return (
    <Notice
      actions={
        <>
          <Button size="sm" onClick={onOpen}>
            Drop my changes
          </Button>
          <Button size="sm" onClick={onKeep}>
            Save as a new draft
          </Button>
        </>
      }
    >
      {message} What you wrote is still here.
    </Notice>
  )
}

export function RestoredNotice({ at, onBack, onKeep }: { at: number; onBack: () => void; onKeep: () => void }) {
  return (
    <Notice
      actions={
        <>
          <Button size="sm" onClick={onBack}>
            Drop them
          </Button>
          <Button size="sm" onClick={onKeep}>
            Keep them
          </Button>
        </>
      }
    >
      Changes you made {whenInSentence(at)} were never saved. They are back on screen, and apply once you save.
    </Notice>
  )
}

export function LostNotice({ backup, onContinue, onDiscard }: { backup: Backup; onContinue: () => void; onDiscard: () => void }) {
  const words = backup.draft.body.trim() || backup.draft.targets.find((target) => target.bodyOverride?.trim())?.bodyOverride?.trim()
  return (
    <Notice
      actions={
        <>
          <Button size="sm" onClick={onDiscard}>
            Discard it
          </Button>
          <Button size="sm" onClick={onContinue}>
            Continue writing it
          </Button>
        </>
      }
    >
      A post from {whenInSentence(backup.at)} was never saved{words ? <>: “{words.length > 70 ? `${words.slice(0, 70).trimEnd()}…` : words}”</> : '.'}
    </Notice>
  )
}

/** Quiet while all is well. */
export function SaveStatus({ state, dirty, onRetry }: { state: SessionState; dirty: boolean; onRetry: () => void }) {
  const { phase, server, error } = state
  if (phase === 'failed') {
    const offline = error instanceof Error && 'status' in error && error.status === 0
    return (
      <div role="alert" className="flex min-w-0 items-center gap-2 text-sm text-brick">
        <p>
          Not saved. {offline ? 'The server cannot be reached. Your text is kept in this browser and saves when the connection is back.' : error instanceof Error ? error.message : ''}
        </p>
        {canRetry(error) ? (
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
      </div>
    )
  }
  const scheduled = server?.status === 'scheduled'
  const words = phase === 'saving' ? 'Saving' : scheduled ? (dirty ? 'Changes not saved yet' : '') : phase === 'waiting' ? 'Saving' : server ? 'Saved' : ''
  return (
    <p role="status" className="text-sm text-muted">
      {words}
    </p>
  )
}

/** Why the post cannot go out yet, with a way to each problem. */
export function BlockedDialog({ title, list, nameOf, onGo, onClose }: { title: string; list: Blocker[]; nameOf: (channelId: string) => string; onGo: (part: Blocker['part']) => void; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={title} description={list.length === 1 ? 'One thing to fix first.' : `${list.length} things to fix first.`}>
      <ul className="border-t border-line">
        {list.map(({ part, message }) => (
          <li key={`${typeof part === 'string' ? part : part.channelId} ${message}`} className="flex items-center gap-3 border-b border-line py-2.5">
            <p className="min-w-0 flex-1">
              {typeof part === 'string' ? null : <span className="block font-semibold">{nameOf(part.channelId)}</span>}
              {message}
            </p>
            <Button size="sm" onClick={() => onGo(part)}>
              Go there
            </Button>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
