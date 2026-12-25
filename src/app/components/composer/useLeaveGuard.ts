import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useConfirm } from '@/components/ui/overlay'

/**
 * Asks before a link in the app is followed, or the tab is closed, while
 * something would be left unfinished. `reason` is null when leaving is fine.
 * The Back button cannot be stopped; unsaved text is kept in this browser.
 */
export function useLeaveGuard({ reason, dirty }: { reason: () => string | null; dirty: () => boolean }) {
  const navigate = useNavigate()
  const confirm = useConfirm()
  const { pathname } = useLocation()
  const latest = useRef({ reason, dirty })
  useEffect(() => {
    latest.current = { reason, dirty }
  })

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (latest.current.dirty() || latest.current.reason()) event.preventDefault()
    }
    const onClick = async (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return
      const link = event.target instanceof Element ? event.target.closest('a') : null
      if (!link?.href || link.target === '_blank' || link.hasAttribute('download') || link.origin !== window.location.origin) return
      if (link.getAttribute('href')?.startsWith('#')) return

      const body = latest.current.reason()
      // The address changes without the router when a new post gets its id, so
      // the router would replace this page's history entry instead of adding one.
      const routerIsBehind = window.location.pathname !== pathname
      if (!body && !routerIsBehind) return
      event.preventDefault()
      event.stopPropagation()
      if (!body || (await confirm({ title: 'Leave this post?', body, action: 'Leave' }))) navigate(link.pathname + link.search + link.hash)
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, { capture: true })
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClick, { capture: true })
    }
  }, [confirm, navigate, pathname])
}
