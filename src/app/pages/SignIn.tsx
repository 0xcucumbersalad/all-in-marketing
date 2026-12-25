import { useQuery } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/ui/feedback'
import { Field, Input } from '@/components/ui/field'
import { api } from '@/lib/api'

/** Signs the owner in, or creates the owner the first time a deployment is opened. */
export function SignIn() {
  const setup = useQuery({ queryKey: ['setup'], queryFn: api.setupNeeded })
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const creating = setup.data?.needed ?? false

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: string) => String(form.get(name) ?? '')
    setBusy(true)
    setError(null)
    try {
      if (creating) await api.setup({ code: value('code'), name: value('name'), email: value('email'), password: value('password') })
      else await api.signIn(value('email'), value('password'))
      // A fresh load, because the address can be ahead of the router: a new post
      // gets its own on the first save, and this brings back that post.
      window.location.reload()
    } catch (reason) {
      setError(reason)
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-dvh flex-col bg-pine sm:justify-center">
      <div className="px-6 pt-14 pb-6 text-white sm:mx-auto sm:w-96 sm:px-0 sm:pt-0">
        <p className="type-title text-2xl">Runsheet</p>
        <p className="mt-1 text-white/85">Write a post once. Send it everywhere, on time.</p>
      </div>
      <form onSubmit={submit} className="flex flex-1 flex-col gap-4 bg-surface p-6 sm:mx-auto sm:w-96 sm:flex-none sm:rounded-panel">
        <h1 className="text-lg font-semibold">{creating ? 'Create the owner account' : 'Sign in'}</h1>
        {error ? <ErrorNotice error={error} /> : null}
        {creating ? (
          <>
            <Field label="Setup code" hint="The SETUP_CODE secret you set on the Worker.">
              <Input name="code" type="password" autoComplete="off" required />
            </Field>
            <Field label="Your name">
              <Input name="name" autoComplete="name" required />
            </Field>
          </>
        ) : null}
        <Field label="Email">
          <Input name="email" type="email" autoComplete="username" required />
        </Field>
        <Field label="Password" hint={creating ? 'At least 10 characters.' : undefined}>
          <Input name="password" type="password" autoComplete={creating ? 'new-password' : 'current-password'} minLength={creating ? 10 : undefined} required />
        </Field>
        <Button type="submit" variant="primary" busy={busy}>
          {creating ? 'Create account' : 'Sign in'}
        </Button>
      </form>
    </main>
  )
}
