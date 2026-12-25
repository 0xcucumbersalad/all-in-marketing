import type { ReactNode } from 'react'
import type { ConnectProvider } from '@shared/contract'
import { CopyValue } from './CopyValue'

export interface Guide {
  id: ConnectProvider
  title: string
  /** As in "X keys saved". */
  name: string
  about: string
  idLabel: string
  secretLabel: string
  connect: string
  /** `callback` is the address to register, ready to copy. */
  steps: (callback: ReactNode) => ReactNode[]
}

const Out = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2 hover:text-pine">
    {children}
  </a>
)
/** A label in the platform's own console. */
const On = ({ children }: { children: string }) => <strong className="font-semibold">{children}</strong>

const META_PERMISSIONS = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'instagram_basic',
  'instagram_content_publish',
  'ads_management',
  'business_management',
]

// The long version, with sources, is docs/connecting-accounts.md. Keep the two in step.
export const GUIDES: Guide[] = [
  {
    id: 'x',
    title: 'X',
    name: 'X',
    about: 'X charges your app for each post: $0.015, or $0.20 with a link in it. You buy credits in advance.',
    idLabel: 'Client ID',
    secretLabel: 'Client Secret',
    connect: 'Connect X',
    steps: (callback) => [
      <>
        Sign in to <Out href="https://console.x.com">console.x.com</Out> and create an app.
      </>,
      <>
        In the app, turn on user authentication with <On>OAuth 2.0</On>. Choose <On>Read and write</On>, and <On>Web App, Automated App or Bot</On> as the type.
      </>,
      <>Add this callback address: {callback}</>,
      <>
        Copy the <On>OAuth 2.0 Client ID</On> and <On>Client Secret</On> into the fields below. X shows the secret once. The API key and bearer token are something else.
      </>,
      <>Buy credits there, and set a spending limit.</>,
    ],
  },
  {
    id: 'meta',
    title: 'Facebook, Instagram and ads',
    name: 'Meta',
    about: 'One Meta app covers all three. You need a Facebook Page, and for Instagram a business or creator account linked to it.',
    idLabel: 'App ID',
    secretLabel: 'App secret',
    connect: 'Connect with Meta',
    steps: (callback) => [
      <>
        <Out href="https://developers.facebook.com/apps/creation/">Create a Meta app</Out> with these use cases: <On>Manage everything on your Page</On>, <On>Manage messaging and content on Instagram</On> and{' '}
        <On>Create & manage ads with Marketing API</On>.
      </>,
      <>
        Open each use case, choose <On>Customize</On>, and add whichever of these permissions it lists. For Instagram, pick <On>API setup with Facebook Login</On>.
        <span className="mt-1 block text-sm text-muted">{META_PERMISSIONS.join(', ')}</span>
      </>,
      <>
        Under <On>Facebook Login for Business</On>, <On>Settings</On>, add this to <On>Valid OAuth redirect URIs</On>: {callback}
      </>,
      <>
        Under <On>App settings</On>, <On>Basic</On>, copy the <On>App ID</On> and <On>App secret</On> into the fields below. Fill in the privacy policy, icon and category there too.
      </>,
      <>
        <On>Publish</On> the app. Until you do, only you can see the posts it makes.
      </>,
    ],
  },
  {
    id: 'threads',
    title: 'Threads',
    name: 'Threads',
    about: 'Part of a Meta app, with an ID and a secret of its own.',
    idLabel: 'Threads app ID',
    secretLabel: 'Threads app secret',
    connect: 'Connect Threads',
    steps: (callback) => [
      <>
        In your <Out href="https://developers.facebook.com/apps/">Meta app</Out>, or a new one, add the use case <On>Access the Threads API</On>. Choose <On>Customize</On> and add <On>threads_content_publish</On>.
      </>,
      <>
        Open <On>Settings</On> in that use case and add this redirect address: {callback}
        <span className="mt-1 block text-sm text-muted">The form also wants a deauthorize and a data deletion address. Your privacy page will do for both.</span>
      </>,
      <>
        Copy the <On>Threads app ID</On> and <On>Threads app secret</On> from that page into the fields below. They are not the main ones of the Meta app.
      </>,
      <>
        Under <On>App roles</On>, add your Threads account as a <On>Threads Tester</On>. Then accept on Threads: <Out href="https://www.threads.com/settings/account">Account settings</Out>, <On>Website permissions</On>.
      </>,
    ],
  },
]

export const callbackField = (guide: Guide, callback: string) => <CopyValue value={callback} label={`callback address for ${guide.name}`} className="mt-1.5" />
