import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, type ReactNode, useState } from 'react'
import { toast } from 'sonner'
import type { AppKeys, SaveKeysInput, Settings } from '@shared/contract'
import { Section } from '@/components/page'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/ui/feedback'
import { Field, Input } from '@/components/ui/field'
import { useConfirm } from '@/components/ui/overlay'
import { api, keys, messageOf, RequestError } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { callbackField, type Guide } from './guides'

/** What the server refuses until the person has agreed to it. */
const QUESTIONS: Record<string, { accept: NonNullable<SaveKeysInput['accept']>[number]; title: string; action: string }> = {
  must_reconnect: { accept: 'reconnect', title: 'Accounts will need reconnecting', action: 'Replace keys' },
  keys_refused: { accept: 'refused', title: 'These keys were not accepted', action: 'Save anyway' },
}

/** `note` says what stands in the way of using this platform from here. */
export function KeysSection({ guide, app, note }: { guide: Guide; app: AppKeys; note?: ReactNode }) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [replacing, setReplacing] = useState(false)
  const editing = !app.source || replacing

  const changed = (settings: Settings) => {
    queryClient.setQueryData(keys.settings(), settings)
    for (const queryKey of [keys.connectStatus(), keys.channels(), keys.ads()]) void queryClient.invalidateQueries({ queryKey })
  }

  const save = useMutation({
    mutationFn: async (pair: { id: string; secret: string }) => {
      const accept: NonNullable<SaveKeysInput['accept']> = []
      for (;;) {
        try {
          return await api.saveKeys(guide.id, { ...pair, accept })
        } catch (error) {
          const question = error instanceof RequestError ? QUESTIONS[error.code] : undefined
          if (!question || accept.includes(question.accept)) throw error
          if (!(await confirm({ title: question.title, body: messageOf(error), action: question.action }))) {
            // Changing your mind is not an error, but wrong keys still are.
            if (question.accept === 'refused') throw error
            return null
          }
          accept.push(question.accept)
        }
      }
    },
    onSuccess: (settings) => {
      if (!settings) return
      changed(settings)
      setReplacing(false)
      toast.success(`${guide.name} keys saved`)
    },
  })

  const remove = useMutation({
    mutationFn: async () => {
      const sure = await confirm({
        title: `Remove the ${guide.name} keys?`,
        body: `Runsheet deletes them. Accounts cannot be connected until you add keys again. Your app at ${guide.name} is not touched.`,
        action: 'Remove keys',
        danger: true,
      })
      return sure ? api.removeKeys(guide.id) : null
    },
    onSuccess: (settings) => {
      if (!settings) return
      changed(settings)
      toast.success(`${guide.name} keys removed`)
    },
    onError: (error) => toast.error(messageOf(error)),
  })

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    save.mutate({ id: String(form.get('id')).trim(), secret: String(form.get('secret')).trim() })
  }
  const cancel = () => {
    save.reset()
    setReplacing(false)
  }

  return (
    <Section id={guide.id} title={guide.title} about={guide.about}>
      <div className="flex max-w-2xl flex-col gap-4 px-4 pt-1 pb-3 sm:px-6 lg:py-2.5 lg:pl-0">
        {app.source && !replacing ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <dl className="flex min-w-0 flex-1 basis-60 flex-wrap gap-x-8 gap-y-2">
              <div className="min-w-0">
                <dt className="text-sm text-muted">{guide.idLabel}</dt>
                <dd className="font-semibold wrap-anywhere">{app.id}</dd>
              </div>
              <div>
                <dt className="text-sm text-muted">{guide.secretLabel}</dt>
                <dd>{app.savedAt === null ? 'Set on the Worker' : `Encrypted, saved ${formatDate(app.savedAt)}`}</dd>
              </div>
            </dl>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="primary">
                <a href={api.connectUrl(guide.id)}>{guide.connect}</a>
              </Button>
              <Button onClick={() => setReplacing(true)}>Replace keys</Button>
              {app.source === 'saved' ? (
                <Button variant="ghost" busy={remove.isPending} onClick={() => remove.mutate()}>
                  Remove
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {note ? <p className="bg-sunken px-3 py-2">{note}</p> : null}

        {/* Closed while something is in the way, because the callback address in it would be the wrong one to register.
            Remounted when that or the keys change, and otherwise left the way the person put it. */}
        <details key={`${app.source} ${Boolean(note)}`} open={!app.source && !note}>
          <summary className="w-fit cursor-pointer font-semibold">How to get the keys</summary>
          <ol className="mt-2 flex list-decimal flex-col gap-2.5 pl-5 marker:text-muted">
            {guide.steps(callbackField(guide, app.callback)).map((step, index) => (
              <li key={index} className="pl-1">
                {step}
              </li>
            ))}
          </ol>
        </details>

        {editing ? (
          <form onSubmit={submit} className="flex flex-col gap-3">
            {save.error ? <ErrorNotice error={save.error} /> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={guide.idLabel}>
                <Input name="id" required minLength={6} maxLength={200} autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus={replacing} />
              </Field>
              <Field label={guide.secretLabel}>
                <Input name="secret" type="password" required minLength={6} maxLength={400} autoComplete="off" />
              </Field>
            </div>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" busy={save.isPending}>
                Save {guide.name} keys
              </Button>
              {replacing ? <Button onClick={cancel}>Cancel</Button> : null}
            </div>
          </form>
        ) : null}
      </div>
    </Section>
  )
}
