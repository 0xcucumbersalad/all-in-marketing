import type {
  ActivityPage,
  Ad,
  AdAccount,
  ApiError,
  BoostablePost,
  Channel,
  ConnectBlueskyInput,
  ConnectChoice,
  ConnectProvider,
  ConnectStatus,
  CreateAdInput,
  DemoFeedItem,
  Me,
  Media,
  Post,
  PostStatus,
  PostTarget,
  ResolveTargetInput,
  RetryTargetInput,
  SaveKeysInput,
  SavePostInput,
  Settings,
  SetupInput,
  StartUploadInput,
} from '@shared/contract'

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** Whether the server has stopped accepting our session. `Shell` watches it and offers to sign in. */
let signedOut = false
const watchers = new Set<() => void>()
function setSignedOut(next: boolean) {
  if (signedOut === next) return
  signedOut = next
  for (const watcher of watchers) watcher()
}
export const signedOutStore = {
  get: () => signedOut,
  subscribe(watcher: () => void) {
    watchers.add(watcher)
    return () => void watchers.delete(watcher)
  },
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Try again.')

type Query = Record<string, string | number | undefined>

async function request<T>(method: string, path: string, options: { json?: unknown; body?: BodyInit; query?: Query; signal?: AbortSignal } = {}): Promise<T> {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined) query.set(key, String(value))
  const url = `/api${path}${query.size ? `?${query}` : ''}`

  let response: Response
  try {
    response = await fetch(url, {
      method,
      signal: options.signal,
      headers: options.json === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: options.json === undefined ? options.body : JSON.stringify(options.json),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new RequestError(0, 'offline', 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 204) return undefined as T
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = (body as Partial<ApiError> | null)?.error
    // `/me` is how `App` finds out, and it shows the sign-in page by itself.
    if (error?.code === 'signed_out' && path !== '/me') setSignedOut(true)
    const fallback = (body as { message?: string } | null)?.message ?? 'Runsheet could not do that. Try again in a minute.'
    throw new RequestError(response.status, error?.code ?? 'unknown', error?.message ?? fallback)
  }
  if (path === '/me') setSignedOut(false)
  return body as T
}

const get = <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>('GET', path, { query, signal })
const post = <T>(path: string, json: unknown = {}) => request<T>('POST', path, { json })

export const api = {
  me: () => get<Me>('/me'),
  signIn: (email: string, password: string) => post<unknown>('/auth/sign-in/email', { email, password }),
  signOut: () => post<unknown>('/auth/sign-out'),
  setupNeeded: () => get<{ needed: boolean }>('/setup'),
  setup: (input: SetupInput) => post<unknown>('/setup', input),

  channels: () => get<Channel[]>('/channels'),
  /** Without `force` this is refused as `has_scheduled` while posts are booked on the account. */
  disconnectChannel: (id: string, force = false) => request<void>('DELETE', `/channels/${id}`, { query: { force: force ? 1 : undefined } }),
  /** Asks the platform whether the saved sign-in still works. */
  checkChannel: (id: string) => post<Channel>(`/channels/${id}/check`),
  addDemoChannels: () => post<Channel[]>('/channels/demo'),
  connectStatus: () => get<ConnectStatus>('/connect/status'),
  connectBluesky: (input: ConnectBlueskyInput) => post<Channel>('/connect/bluesky', input),
  /** Open with a full page load; it redirects to the platform. */
  connectUrl: (provider: ConnectProvider) => `/api/connect/${provider}/start`,
  connectChoices: (sessionId: string) => get<ConnectChoice[]>(`/connect/pending/${sessionId}`),
  /** Throws away what a sign-in found, tokens included. */
  discardSignIn: (sessionId: string) => request<void>('DELETE', `/connect/pending/${sessionId}`),
  pickAccounts: (sessionId: string, keys: string[]) => post<Channel[]>(`/connect/pending/${sessionId}`, { keys }),

  settings: () => get<Settings>('/settings'),
  /** Makes the address this page was opened at the app's address. */
  useThisAddress: () => post<Settings>('/settings/address'),
  /** Refused as `must_reconnect` or `keys_refused` until `accept` says that is fine. */
  saveKeys: (provider: ConnectProvider, input: SaveKeysInput) => request<Settings>('PUT', `/settings/keys/${provider}`, { json: input }),
  removeKeys: (provider: ConnectProvider) => request<Settings>('DELETE', `/settings/keys/${provider}`),

  posts: (query: { from?: number; to?: number; status?: PostStatus; limit?: number }) => get<Post[]>('/posts', query),
  post: (id: string) => get<Post>(`/posts/${id}`),
  createPost: (input: SavePostInput) => post<Post>('/posts', input),
  updatePost: (id: string, input: SavePostInput) => request<Post>('PUT', `/posts/${id}`, { json: input }),
  deletePost: (id: string) => request<void>('DELETE', `/posts/${id}`),
  schedulePost: (id: string, scheduledAt: number) => post<Post>(`/posts/${id}/schedule`, { scheduledAt }),
  unschedulePost: (id: string) => post<Post>(`/posts/${id}/unschedule`),
  publishPost: (id: string) => post<Post>(`/posts/${id}/publish`),
  duplicatePost: (id: string) => post<Post>(`/posts/${id}/duplicate`),

  activity: (query: { view?: 'all' | 'attention' | 'in_flight' | 'published'; channelId?: string; cursor?: string; limit?: number }) =>
    get<ActivityPage>('/activity', query),
  retryTarget: (id: string, input: RetryTargetInput = {}) => post<PostTarget>(`/targets/${id}/retry`, input),
  resolveTarget: (id: string, input: ResolveTargetInput) => post<PostTarget>(`/targets/${id}/resolve`, input),
  demoFeed: (channelId?: string) => get<DemoFeedItem[]>('/demo-feed', { channelId }),

  media: () => get<Media[]>('/media'),
  startUpload: (input: StartUploadInput) => post<Media>('/media', input),
  uploadPart: (id: string, partNumber: number, body: Blob, signal?: AbortSignal) =>
    request<{ partNumber: number; etag: string }>('PUT', `/media/${id}/parts/${partNumber}`, { body, signal }),
  completeUpload: (id: string, parts: { partNumber: number; etag: string }[]) => post<Media>(`/media/${id}/complete`, { parts }),
  updateMedia: (id: string, input: { alt: string }) => request<Media>('PATCH', `/media/${id}`, { json: input }),
  /** Also cancels an upload that has not finished. */
  deleteMedia: (id: string) => request<void>('DELETE', `/media/${id}`),

  adAccounts: () => get<AdAccount[]>('/ads/accounts'),
  /** Deletes the saved sign-in. Refused while one of its ads is running. */
  disconnectAdAccount: (id: string) => request<void>('DELETE', `/ads/accounts/${id}`),
  boostablePosts: () => get<BoostablePost[]>('/ads/boostable'),
  ads: () => get<Ad[]>('/ads'),
  createAd: (input: CreateAdInput) => post<Ad>('/ads', input),
  activateAd: (id: string, confirmedTotal: number) => post<Ad>(`/ads/${id}/activate`, { confirmedTotal }),
  pauseAd: (id: string) => post<Ad>(`/ads/${id}/pause`),
  /** Removes the ad from Meta as well. Only for ads that are not running. */
  deleteAd: (id: string) => request<void>('DELETE', `/ads/${id}`),
}

/**
 * Query keys. After changing something, invalidate by the first element:
 * `queryClient.invalidateQueries({ queryKey: keys.posts() })` refreshes every
 * list and every single post. Publishing also changes `activity`.
 */
export const keys = {
  me: () => ['me'] as const,
  channels: () => ['channels'] as const,
  connectStatus: () => ['connect-status'] as const,
  settings: () => ['settings'] as const,
  posts: (query?: object) => (query ? (['posts', query] as const) : (['posts'] as const)),
  post: (id: string) => ['posts', 'one', id] as const,
  activity: (query?: object) => (query ? (['activity', query] as const) : (['activity'] as const)),
  demoFeed: () => ['activity', 'demo-feed'] as const,
  media: () => ['media'] as const,
  ads: () => ['ads'] as const,
  adAccounts: () => ['ads', 'accounts'] as const,
  boostable: () => ['ads', 'boostable'] as const,
}
