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
