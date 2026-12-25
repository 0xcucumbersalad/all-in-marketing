import { useQuery } from '@tanstack/react-query'
import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { Shell } from './components/Shell'
import { ErrorNotice, Spinner } from './components/ui/feedback'
import { api, keys, RequestError } from './lib/api'
import { SignIn } from './pages/SignIn'

const Calendar = lazy(() => import('./pages/Calendar'))
const Composer = lazy(() => import('./pages/Composer'))
const Activity = lazy(() => import('./pages/Activity'))
const DemoFeed = lazy(() => import('./pages/DemoFeed'))
const Library = lazy(() => import('./pages/Library'))
const Accounts = lazy(() => import('./pages/Accounts'))
const Ads = lazy(() => import('./pages/Ads'))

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
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </Shell>
  )
}
