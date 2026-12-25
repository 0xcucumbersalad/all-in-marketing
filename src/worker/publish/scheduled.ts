import { getDb } from '../db'
import { describe, log } from '../lib/http'
import { withSettings } from '../lib/settings'
import { cleanUpAbandonedUploads } from '../routes/media'
import { liveDeps, type PublishDeps } from './deps'
import { dispatchDue } from './dispatch'
import { dropExpiredSignIns, recoverStuck, refreshExpiring, resendLost } from './sweep'

/** Runs every minute from the Cron Trigger: sends what is due, then tidies up. */
export async function runScheduled(env: Env, now: number, deps: PublishDeps = liveDeps): Promise<void> {
  const db = getDb(env)
  const parts = {
    dispatched: () => dispatchDue(env, now),
    resent: () => resendLost(env, db, now),
    recovered: () => recoverStuck(env, db, now, deps),
    refreshed: async () => refreshExpiring(await withSettings(env, db), db, now, deps),
    signInsDropped: () => dropExpiredSignIns(db, now),
    uploadsDropped: () => cleanUpAbandonedUploads(env, now),
  }

  const report: Record<string, number | string> = {}
  let failed = false
  for (const [name, run] of Object.entries(parts)) {
    try {
      const count = await run()
      if (count > 0) report[name] = count
    } catch (error) {
      // One part failing must not stop the ones after it.
      failed = true
      report[name] = describe(error)
    }
  }
  if (Object.keys(report).length > 0) log(failed ? 'error' : 'info', 'scheduled_run', report)
}
