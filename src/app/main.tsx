import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { Toaster } from 'sonner'
import { App } from './App'
import { ConfirmProvider } from './components/ui/overlay'
import { RequestError } from './lib/api'
import './styles.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      // Another try will not change a 4xx.
      retry: (failures, error) => failures < 2 && !(error instanceof RequestError && error.status >= 400 && error.status < 500),
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ConfirmProvider>
          <App />
          <Toaster
            position="top-center"
            // One at a time: an older one would peek out from behind with half its words.
            visibleToasts={1}
            style={{ fontFamily: 'inherit' }}
            // Clear of the bar at the top, and never over the actions at the bottom of a page.
            offset={{ top: 64 }}
            mobileOffset={{ top: 60 }}
            toastOptions={{
              unstyled: true,
              classNames: {
                toast: 'flex w-full items-center gap-3 rounded-control bg-ink px-4 py-3 text-base text-white shadow-float',
                actionButton: 'ml-auto shrink-0 font-semibold text-marigold underline underline-offset-2',
                error: '!bg-brick-deep',
              },
            }}
          />
        </ConfirmProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
