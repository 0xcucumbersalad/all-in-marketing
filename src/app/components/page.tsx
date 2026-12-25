import clsx from 'clsx'
import { type ReactNode, useEffect } from 'react'

/** Page title and its controls. Sets the browser tab's title too. */
export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  useEffect(() => {
    document.title = `${title} | Runsheet`
  }, [title])
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-4 pb-3 sm:px-6">
      <h1 className="type-title mr-auto text-2xl">{title}</h1>
      {children}
    </header>
  )
}

/** The white working surface. Edge to edge on phones. */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={clsx('bg-surface sm:mx-6 sm:mb-6', className)}>{children}</section>
}

/** One subject on a page like Accounts or Settings: what it is on the left, the thing itself on the right. */
export function Section({ id, title, about, action, children }: { id?: string; title: string; about: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <section id={id} aria-label={title} className="scroll-mt-13 border-b border-line last:border-b-0 lg:grid lg:grid-cols-[19rem_minmax(0,1fr)] lg:gap-x-8">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 pt-4 pb-2 sm:px-6 lg:block lg:pb-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted max-lg:order-last max-lg:col-span-2">{about}</p>
        {action ? <div className="lg:mt-2.5">{action}</div> : null}
      </div>
      <div className="min-w-0 pb-2 lg:py-1.5">{children}</div>
    </section>
  )
}
