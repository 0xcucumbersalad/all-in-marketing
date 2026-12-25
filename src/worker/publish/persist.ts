import { setTimeout as sleep } from 'node:timers/promises'

const PAUSES_MS = [200, 800, 2_000]

/**
 * For writes that record something that already happened outside, such as a
 * post going live or a refresh token being spent. D1 does not retry writes by
 * itself. The write must be safe to run twice.
 */
export async function persist<T>(write: () => Promise<T>): Promise<T> {
  for (const pause of PAUSES_MS) {
    try {
      return await write()
    } catch {
      await sleep(pause)
    }
  }
  return write()
}
