import { Component, type ComponentType, lazy, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { PageHeader, Panel } from './page'
import { Button } from './ui/button'
import { EmptyState } from './ui/feedback'

const RELOADED = 'runsheet.reloaded-at'

/**
 * A page that is fetched when it is first opened. A deploy removes the files of
 * the version before, so in a tab that was already open the fetch fails, and
 * loading the address again brings the new version. Once: if that does not
 * help, `PageGuard` says so.
 */
export const lazyPage = (load: () => Promise<{ default: ComponentType }>) =>
  lazy(() =>
    load().catch((error: unknown) => {
      if (!navigator.onLine || Date.now() - Number(sessionStorage.getItem(RELOADED)) < 30_000) throw error
      sessionStorage.setItem(RELOADED, String(Date.now()))
      window.location.reload()
      return new Promise<never>(() => {})
    }),
  )

/** Keeps the menu, and with it every other page, when one page cannot be shown. */
export function PageGuard({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  return <Boundary pathname={pathname}>{children}</Boundary>
}

interface BoundaryProps {
  pathname: string
  children: ReactNode
}

class Boundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidUpdate(before: BoundaryProps) {
    if (this.state.failed && before.pathname !== this.props.pathname) this.setState({ failed: false })
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <>
        <PageHeader title="Something went wrong" />
        <Panel>
          <EmptyState
            title="This page could not be shown"
            action={
              <Button variant="primary" onClick={() => window.location.reload()}>
                Reload the page
              </Button>
            }
          >
            Reload it. If it happens again, check your connection. The rest of Runsheet still works, and scheduled posts go out as planned.
          </EmptyState>
        </Panel>
      </>
    )
  }
}
