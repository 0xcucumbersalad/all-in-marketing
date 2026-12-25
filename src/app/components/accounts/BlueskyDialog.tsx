import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { FormEvent } from 'react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/ui/feedback'
import { Field, Input } from '@/components/ui/field'
import { Dialog } from '@/components/ui/overlay'
import { api, keys } from '@/lib/api'

const APP_PASSWORDS = 'https://bsky.app/settings/app-passwords'
const APP_PASSWORD_SHAPE = /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i
const FORM = 'connect-bluesky'

/** `handle` is filled in when reconnecting. */
export function BlueskyDialog({ open, handle, onClose }: { open: boolean; handle?: string; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const connect = useMutation({
    mutationFn: api.connectBluesky,
    onSuccess: (channel) => {
      toast.success(`Connected ${channel.displayName} on Bluesky`)
      void queryClient.invalidateQueries({ queryKey: keys.channels() })
      close()
    },
  })
  const close = () => {
    connect.reset()
    setPasswordError(null)
    onClose()
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: string) => String(form.get(name) ?? '').trim()
    // The main password never has this shape, and it should not leave this page.
    const wrongShape = !APP_PASSWORD_SHAPE.test(value('appPassword'))
    setPasswordError(wrongShape ? 'That is not an app password. They are 16 characters in four groups. Do not use your main password here.' : null)
    if (wrongShape) return
    const host = value('service').replace(/^https?:\/\//, '')
    connect.mutate({ handle: value('handle').replace(/^@/, ''), appPassword: value('appPassword'), service: host ? `https://${host}` : undefined })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={handle ? 'Reconnect Bluesky' : 'Connect Bluesky'}
      description="An app password lets Runsheet post for you without knowing your main password. You can delete it on Bluesky at any time."
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" form={FORM} variant="primary" busy={connect.isPending}>
            {handle ? 'Reconnect' : 'Connect'}
          </Button>
        </>
      }
    >
      <form id={FORM} onSubmit={submit} className="flex flex-col gap-4">
        {connect.error ? <ErrorNotice error={connect.error} /> : null}
        <Field label="Handle" hint="Such as northside.bsky.social">
          <Input name="handle" defaultValue={handle} required minLength={3} maxLength={253} autoComplete="off" autoCapitalize="none" spellCheck={false} />
        </Field>
        <Field
          label="App password"
          error={passwordError}
          hint={
            <>
              Make one at{' '}
              <a href={APP_PASSWORDS} target="_blank" rel="noreferrer" className="font-semibold text-ink underline underline-offset-2">
                bsky.app/settings/app-passwords
              </a>{' '}
              and paste it here.
            </>
          }
        >
          <Input name="appPassword" type="password" placeholder="xxxx-xxxx-xxxx-xxxx" required maxLength={100} autoComplete="off" onChange={() => setPasswordError(null)} />
        </Field>
        <details>
          <summary className="cursor-pointer text-sm font-semibold">My account is on another server</summary>
          <Field label="Server address" hint="Leave empty for bsky.social." className="mt-3">
            <Input name="service" placeholder="pds.example.com" autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </Field>
        </details>
      </form>
    </Dialog>
  )
}
