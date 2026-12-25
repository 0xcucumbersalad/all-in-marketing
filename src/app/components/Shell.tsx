import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { CalendarDays, CircleUser, Images, ListChecks, LogOut, Megaphone, PenLine, Settings, Users } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from 'react'
import { Link, NavLink, useLocation } from 'react-router'
import { toast } from 'sonner'
import type { Me } from '@shared/contract'
import { api, keys, messageOf, signedOutStore } from '@/lib/api'
import { rescueFocus } from '@/lib/focus'
import { Button } from './ui/button'
import { Menu } from './ui/overlay'

const sections = [
  { to: '/', label: 'Calendar', icon: CalendarDays },
  { to: '/activity', label: 'Activity', icon: ListChecks },
  { to: '/library', label: 'Library', icon: Images },
  { to: '/ads', label: 'Ads', icon: Megaphone },
  { to: '/accounts', label: 'Accounts', icon: Users },
  { to: '/settings', label: 'Settings', icon: Settings },
]

export function Shell({ user, children }: { user: Me['user']; children: ReactNode }) {
  const queryClient = useQueryClient()
  const counts = useQuery({
    queryKey: keys.activity({ counts: true }),
    queryFn: () => api.activity({ view: 'attention', limit: 1 }),
    select: (page) => page.counts,
    refetchInterval: 30_000,
  })
  const attention = counts.data?.attention ?? 0

  const signedOut = useSyncExternalStore(signedOutStore.subscribe, signedOutStore.get)

  const { pathname } = useLocation()
  const shown = useRef(pathname)
  useEffect(() => {
    if (shown.current !== pathname) rescueFocus()
    shown.current = pathname
  }, [pathname])

  const signOut = async () => {
    try {
      await api.signOut()
      queryClient.clear()
      window.location.assign('/')
    } catch (error) {
      toast.error(messageOf(error))
    }
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only z-50 bg-surface px-4 py-2 font-semibold focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
        Skip to content
      </a>
      <div className="sticky top-0 z-30 flex h-13 items-stretch gap-6 bg-pine px-4 text-white sm:px-6">
        <Link to="/" className="type-title flex items-center text-lg focus-visible:outline-marigold">
          Runsheet
        </Link>
        <nav aria-label="Sections" className="hidden items-stretch gap-1 md:flex">
          {sections.map(({ to, label }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                clsx(
                  'flex items-center gap-1.5 border-b-3 px-3 pt-0.75 font-semibold focus-visible:-outline-offset-4 focus-visible:outline-marigold',
                  isActive ? 'border-marigold' : 'border-transparent text-white/80 hover:text-white',
                )
              }
            >
              {label}
              {to === '/activity' ? <AttentionCount count={attention} /> : null}
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <Button asChild className="border-0 bg-marigold! text-ink! hover:bg-white! focus-visible:outline-marigold">
            <Link to="/compose">
              <PenLine size={16} aria-hidden />
              Write a post
            </Link>
          </Button>
          <Menu
            trigger={
              <button type="button" aria-label={`Account menu for ${user.name}`} className="flex size-9 items-center justify-center rounded-control hover:bg-white/15 focus-visible:outline-marigold pointer-coarse:size-11">
                <CircleUser size={20} aria-hidden />
              </button>
            }
            items={[{ label: 'Sign out', icon: LogOut, onSelect: signOut }]}
          />
        </div>
      </div>

      {signedOut ? (
        <div role="alert" className="sticky top-13 z-30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-plum-wash px-4 py-2 text-plum sm:px-6">
          <p className="min-w-0 flex-1 basis-60">You have been signed out, so nothing can be saved. A post you are writing is kept in this browser.</p>
          {/* Finds out that the session is gone, and `App` shows the sign-in page at this address. */}
          <Button size="sm" onClick={() => void queryClient.invalidateQueries({ queryKey: keys.me() })}>
            Sign in
          </Button>
        </div>
      ) : null}

      <main id="main" tabIndex={-1} className="flex flex-1 flex-col outline-none max-md:pb-16">
        {children}
      </main>

      <nav aria-label="Sections" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
        {sections.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            className={({ isActive }) =>
              clsx('relative flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-semibold', isActive ? 'text-pine' : 'text-muted')
            }
          >
            <Icon size={20} aria-hidden />
            {label}
            {to === '/activity' && attention > 0 ? (
              <span className="absolute top-1 left-1/2 ml-1.5">
                <AttentionCount count={attention} />
              </span>
            ) : null}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

function AttentionCount({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <span className="flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-brick px-1 text-xs text-white" aria-label={`${count} need attention`}>
      {count > 99 ? '99+' : count}
    </span>
  )
}
