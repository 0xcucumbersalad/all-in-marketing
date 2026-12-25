/**
 * Gets a local copy ready: secrets, database, sample media and sample posts.
 *
 *   bun run setup            first run, or after pulling new migrations
 *   bun run setup --reset    wipe local data and start again
 *
 * Only ever touches local state under .wrangler/.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { hashPassword } from 'better-auth/crypto'
import { getPlatformProxy } from 'wrangler'

const root = path.resolve(import.meta.dirname, '..')
const port = process.env.PORT ?? '5180'
const LOGIN = { email: 'owner@runsheet.local', password: 'runsheet-local' }

const [major = 0, minor = 0] = spawnSync('node', ['-p', 'process.versions.node']).stdout.toString().split('.').map(Number)
if (major < 22 || (major === 22 && minor < 19)) {
  console.error(`Wrangler needs Node 22.19 or newer, and this shell has ${major}.${minor}. Run \`nvm use\` first.`)
  process.exit(1)
}

function wrangler(...args: string[]): string {
  const run = spawnSync(path.join(root, 'node_modules/.bin/wrangler'), args, {
    cwd: root,
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
  })
  if (run.status !== 0) {
    console.error(`wrangler ${args.join(' ')} failed:\n${run.stdout}${run.stderr}`)
    process.exit(1)
  }
  return run.stdout.toString()
}

// ------------------------------------------------------------------ secrets

const devVars = path.join(root, '.dev.vars')
if (!existsSync(devVars) || readFileSync(devVars, 'utf8').includes('ENCRYPTION_KEY=""')) {
  const random = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64')
  writeFileSync(
    devVars,
    readFileSync(path.join(root, '.dev.vars.example'), 'utf8')
      .replace('PUBLIC_URL="http://localhost:5180"', `PUBLIC_URL="http://localhost:${port}"`)
      .replace('BETTER_AUTH_SECRET=""', `BETTER_AUTH_SECRET="${random(32)}"`)
      .replace('ENCRYPTION_KEY=""', `ENCRYPTION_KEY="${random(32)}"`)
      .replace('SETUP_CODE=""', `SETUP_CODE="${random(12)}"`),
  )
  console.log('Wrote .dev.vars with fresh local secrets.')
}

// ----------------------------------------------------------------- database

if (process.argv.includes('--reset')) {
  rmSync(path.join(root, '.wrangler/state'), { recursive: true, force: true })
  console.log('Cleared local data.')
}
wrangler('d1', 'migrations', 'apply', 'DB', '--local')

// One process with the local bindings, instead of starting Wrangler for every file and query.
const local = await getPlatformProxy<Pick<Env, 'DB' | 'MEDIA'>>()
const { DB, MEDIA } = local.env
if ((await DB.prepare('SELECT COUNT(*) AS n FROM user').first<number>('n'))! > 0) {
  console.log('Database is up to date. Sample data was already there; use --reset to start over.')
  await local.dispose()
  process.exit(0)
}

// -------------------------------------------------------------- sample data

const now = Date.now()
const toColumn = (value: unknown) => {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  return typeof value === 'object' ? JSON.stringify(value) : value
}
const statements: D1PreparedStatement[] = []
const insert = (table: string, row: Record<string, unknown>) => {
  const columns = Object.keys(row)
  statements.push(
    DB.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).bind(...Object.values(row).map(toColumn)),
  )
}

/** `day` counts from today. Local time. */
const at = (day: number, hour: number, minute = 0) => new Date(new Date().setHours(hour, minute, 0, 0) + day * 86_400_000).getTime()

insert('user', { id: 'owner', name: 'Sam Reyes', email: LOGIN.email, email_verified: true })
insert('account', { id: 'owner-login', account_id: 'owner', provider_id: 'credential', user_id: 'owner', password: await hashPassword(LOGIN.password), updated_at: now })

const channels = {
  fb: ['facebook', 'Northside Cycles', 'Northside Cycles'],
  ig: ['instagram', 'northsidecycles', 'Northside Cycles'],
  x: ['x', '@northsidecycles', 'Northside Cycles'],
  bsky: ['bluesky', '@northsidecycles.example', 'Northside Cycles'],
  threads: ['threads', 'northsidecycles', 'Northside Cycles'],
  igw: ['instagram', 'northsideworkshop', 'Northside Workshop'],
} as const
type ChannelKey = keyof typeof channels
for (const [key, [platform, handle, displayName]] of Object.entries(channels)) {
  insert('channels', { id: `demo-${key}`, platform, external_id: `demo-${key}`, handle, display_name: displayName, is_demo: true, status: 'active', created_at: now, updated_at: now })
}

const images = {
  tuneup: ['winter-tune-up.jpg', 1080, 1350, 'Poster: winter tune-up, 45 dollars until 10 January'],
  closed: ['closed-25-26.jpg', 1080, 1080, 'Poster: closed 25 and 26 December, open again Sunday at 9'],
  ride: ['sunday-ride.jpg', 1080, 1350, 'Poster: Sunday ride, 8 am from the shop door'],
  kids: ['kids-trade-in.jpg', 1080, 1080, "Poster: trade in a kids' bike they have outgrown"],
  tourer: ['steel-tourers.jpg', 1200, 675, 'Poster: steel touring bikes, four sizes in stock'],
} as const
type ImageKey = keyof typeof images
for (const [key, [filename, width, height, alt]] of Object.entries(images)) {
  const file = path.join(root, 'seed', filename)
  const objectKey = `sample-${key}.jpg`
  await MEDIA.put(objectKey, readFileSync(file), { httpMetadata: { contentType: 'image/jpeg' } })
  insert('media', { id: `media-${key}`, key: objectKey, kind: 'image', mime: 'image/jpeg', filename, bytes: statSync(file).size, width, height, alt, ready: true, created_at: at(-6, 10) })
}

interface SamplePost {
  body: string
  when: number | null
  images?: ImageKey[]
  to: Partial<Record<ChannelKey, { text?: string; status?: string; code?: string; error?: string }>>
}

const samples: SamplePost[] = [
  {
    body: "Chain skipping, brakes squealing, gears doing their own thing? Book a winter tune-up: clean, true, adjust and test ride for $45. Drop off before noon and it's ready the next day.",
    when: at(-4, 9),
    images: ['tuneup'],
    to: { fb: {}, ig: {}, x: { text: 'Chain skipping? Brakes squealing? Winter tune-up, $45. Drop off before noon, ready the next day.' }, threads: {} },
  },
  {
    body: 'We have the 54 and 56 back in stock in both colours. Steel frame, rack mounts front and rear, room for 45 mm tyres.',
    when: at(-3, 12, 30),
    images: ['tourer'],
    to: { fb: {}, bsky: {}, x: { status: 'failed', code: 'rejected', error: 'X refused this post: you already said that. Change the text, then retry.' } },
  },
  {
    body: 'A rider brought in this 1987 tourer with its original hubs still spinning smooth. New cables, new tape, and back out the door.',
    when: at(-2, 17),
    to: { bsky: {}, threads: { status: 'unknown', code: 'connection_lost', error: 'The connection to Threads dropped while the post was being sent. It may be live.' }, x: {} },
  },
  {
    body: "Last day to pick up before the break. We're here until 6 tonight, then closed on the 25th and 26th. Back Sunday at 9.",
    when: at(-1, 10),
    images: ['closed'],
    to: { fb: {}, ig: {}, x: {}, bsky: {}, threads: {} },
  },
  {
    body: "Sunday ride leaves from the shop door at 8. About 35 km, one proper hill, coffee at the end. Bring lights, it'll be grey.",
    when: at(1, 9),
    images: ['ride'],
    to: { fb: {}, ig: {}, bsky: {}, threads: {} },
  },
  {
    body: 'Doors open again at 9 this morning. If your new bike needs its first adjustment, bring it by and we will do it while you wait.',
    when: at(2, 8, 30),
    to: { fb: {}, x: {}, threads: {} },
  },
  {
    body: "Outgrown over the holidays? Trade in a kids' bike and take its value off the next size up. We fix up the old ones and pass them on.",
    when: at(3, 11),
    images: ['kids'],
    to: { fb: {}, ig: {}, bsky: {} },
  },
  {
    body: 'On the stand today: full strip and rebuild on a ten-year-old commuter. Worth it? Ask the owner, who has ridden it 30,000 km.',
    when: at(4, 16),
    images: ['tourer'],
    to: { igw: {}, threads: {} },
  },
  {
    body: 'New Year hours: open until 2 on the 31st, closed on the 1st, back to normal on the 2nd.',
    when: at(5, 9),
    to: { fb: {}, x: {}, bsky: {}, threads: {} },
  },
  {
    body: 'Two weeks left on the $45 winter tune-up. Weekday mornings have the shortest wait. Book at https://northsidecycles.example/tune-up',
    when: at(7, 10),
    images: ['tuneup'],
    to: { fb: {}, ig: { text: 'Two weeks left on the $45 winter tune-up. Weekday mornings have the shortest wait. Link in bio.' }, x: {} },
  },
  { body: 'How to fix a flat in five steps (carousel, still need photos of steps 3 and 4)', when: null, images: ['tourer', 'kids'], to: { ig: {}, igw: {} } },
  { body: 'We are hiring a weekend mechanic. Tell us what you ride and what you last fixed.', when: null, to: { fb: {}, threads: {} } },
  { body: 'Ask us anything about winter tyres', when: null, to: {} },
]

samples.forEach(({ body, when, images: pictures = [], to }, index) => {
  const postId = `post-${String(index + 1).padStart(2, '0')}`
  const past = when !== null && when < now
  const targets = Object.entries(to).map(([channel, target]) => ({ channel, ...target, status: past ? (target.status ?? 'published') : when ? 'scheduled' : 'draft' }))
  const status = !when ? 'draft' : !past ? 'scheduled' : targets.some((t) => t.status !== 'published') ? 'attention' : 'published'
  const created = Math.min(now, when ?? now) - 2 * 86_400_000 - index * 60_000
  insert('posts', { id: postId, body, status, scheduled_at: when, created_at: created, updated_at: past ? when : created })
  pictures.forEach((picture, position) => insert('post_media', { post_id: postId, media_id: `media-${picture}`, position }))

  for (const target of targets) {
    const targetId = `${postId}-${target.channel}`
    const published = target.status === 'published'
    const feedId = `feed-${targetId}`
    const text = target.text ?? body
    insert('post_targets', {
      id: targetId,
      post_id: postId,
      channel_id: `demo-${target.channel}`,
      body_override: target.text ?? null,
      options: {},
      status: target.status,
      attempts: past ? 1 : 0,
      next_run_at: when && !past ? when : null,
      external_id: published ? feedId : null,
      external_url: published ? `/demo-feed#${feedId}` : null,
      error_code: target.code ?? null,
      error_message: target.error ?? null,
      published_at: published ? when! + 4_000 : null,
      updated_at: past ? when! + 4_000 : created,
    })
    const event = (kind: string, message: string, time: number) => insert('events', { post_id: postId, target_id: targetId, kind, message, at: time })
    if (when) event('scheduled', 'Scheduled.', created)
    if (past) event('sent', 'Sending.', when + 1_000)
    if (published) {
      event('published', 'Published.', when! + 4_000)
      insert('demo_feed', { id: feedId, channel_id: `demo-${target.channel}`, body: text, media_keys: pictures.map((p) => `sample-${p}.jpg`), at: when! + 4_000 })
    }
    if (past && !published) event(target.status, target.error!, when + 4_000)
  }
})

insert('ad_accounts', { id: 'demo-ads', external_id: 'act_demo', name: 'Northside Cycles', currency: 'USD', is_demo: true, created_at: now })
insert('ads', {
  id: 'ad-01',
  ad_account_id: 'demo-ads',
  target_id: 'post-01-fb',
  name: 'Winter tune-up',
  daily_budget: 1200,
  start_at: at(-3, 8),
  end_at: at(11, 8),
  audience: { countries: ['US'], ageMin: 25, ageMax: 60 },
  status: 'active',
  campaign_id: 'demo-c1',
  ad_set_id: 'demo-s1',
  creative_id: 'demo-k1',
  external_ad_id: 'demo-a1',
  created_at: at(-3, 7),
  updated_at: at(-3, 8),
})

await DB.batch(statements)
await local.dispose()

console.log(`\nReady. Run \`bun run dev\` and open http://localhost:${port}\nSign in with ${LOGIN.email} and ${LOGIN.password}`)
