import { useQuery } from '@tanstack/react-query'
import { Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { lazyPage, PageGuard } from './components/PageGuard'
import { Shell } from './components/Shell'
import { ErrorNotice, Spinner } from './components/ui/feedback'
import { api, keys, RequestError } from './lib/api'
import { SignIn } from './pages/SignIn'

const Calendar = lazyPage(() => import('./pages/Calendar'))
const Composer = lazyPage(() => import('./pages/Composer'))
const Activity = lazyPage(() => import('./pages/Activity'))
const DemoFeed = lazyPage(() => import('./pages/DemoFeed'))
const Library = lazyPage(() => import('./pages/Library'))
const Accounts = lazyPage(() => import('./pages/Accounts'))
const Ads = lazyPage(() => import('./pages/Ads'))
const Settings = lazyPage(() => import('./pages/Settings'))

const Loading = () => (
  <div role="status" className="flex items-center gap-2 p-6 text-muted">
    <Spinner /> Loading
  </div>
)

export function App() {
  const me = useQuery({ queryKey: keys.me(), queryFn: api.me, staleTime: Infinity })

  if (me.isPending) return <Loading />
  if (me.error instanceof RequestError && me.error.status === 401) return <SignIn />
  if (me.error) return <ErrorNotice error={me.error} onRetry={() => me.refetch()} />

  return (
    <Shell user={me.data.user}>
      <PageGuard>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route index element={<Calendar />} />
            <Route path="compose" element={<Composer key="new" />} />
            <Route path="compose/:id" element={<Composer />} />
            <Route path="activity" element={<Activity />} />
            <Route path="demo-feed" element={<DemoFeed />} />
            <Route path="library" element={<Library />} />
            <Route path="accounts" element={<Accounts />} />
            <Route path="ads" element={<Ads />} />
            <Route path="settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </PageGuard>
    </Shell>
  )
}
