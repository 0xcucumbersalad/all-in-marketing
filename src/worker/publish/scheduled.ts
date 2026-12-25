import { dispatchDue } from './dispatch'

/** Runs every minute from the Cron Trigger. */
export async function runScheduled(env: Env, now: number): Promise<void> {
  await dispatchDue(env, now)
}
