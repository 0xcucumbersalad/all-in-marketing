import type { Draft } from './draft'

// What the composer keeps in this browser. Storage can be full, blocked or
// edited by hand, so reading never throws and writing is best effort.

const ACCOUNTS = 'runsheet.composer.accounts'
const LANGUAGE = 'runsheet.composer.bluesky-language'
const UNSAVED = 'runsheet.composer.unsaved.'
const NEW = 'new-'

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Full or blocked. The post is still on screen and still saving to the server.
  }
}

export const lastAccounts = {
  read(): string[] {
    const value = read(ACCOUNTS)
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []
  },
  write: (ids: string[]) => write(ACCOUNTS, ids),
}

export const postLanguage = {
  read(): string {
    const value = read(LANGUAGE)
    return typeof value === 'string' && value ? value : (navigator.language.split('-')[0] ?? 'en')
  },
  write: (language: string) => write(LANGUAGE, language),
}

// ------------------------------------------------------------ unsaved text

export interface Backup {
  draft: Draft
  /** The server version the text was based on. Null for a post that was never saved. */
  base: number | null
  at: number
}

const isBackup = (value: unknown): value is Backup => {
  const { draft, at } = (value ?? {}) as Partial<Backup>
  return (
    typeof at === 'number' &&
    typeof draft?.body === 'string' &&
    [draft.media, draft.targets, draft.shelved].every(Array.isArray)
  )
}

/** Posts open in this tab right now, which are not lost. Counted, because leaving one page and opening the next can overlap. */
const open = new Map<string, number>()
const count = (key: string, change: number) => open.set(key, (open.get(key) ?? 0) + change)

export const backups = {
  newKey: () => `${NEW}${crypto.randomUUID()}`,
  read(key: string): Backup | null {
    const value = read(UNSAVED + key)
    return isBackup(value) ? value : null
  },
  write: (key: string, backup: Backup) => write(UNSAVED + key, backup),
  remove(key: string) {
    try {
      localStorage.removeItem(UNSAVED + key)
    } catch {
      // Blocked storage has nothing to remove.
    }
  },
  /** Marks a post as open until the returned function runs. */
  hold(key: string) {
    count(key, 1)
    return () => void count(key, -1)
  },
  /** The newest post that was written here and never reached the server. */
  lost(): { key: string; backup: Backup } | null {
    let found: { key: string; backup: Backup } | null = null
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const name = localStorage.key(index)
        if (!name?.startsWith(UNSAVED + NEW)) continue
        const key = name.slice(UNSAVED.length)
        const backup = open.get(key) ? null : backups.read(key)
        if (backup && (!found || backup.at > found.backup.at)) found = { key, backup }
      }
    } catch {
      return null
    }
    return found
  },
}
