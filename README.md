# Runsheet

Write a post once, adjust it per platform, schedule it, and it goes out on every account you picked: X, Bluesky, Facebook Pages, Instagram and Threads. Published Page posts can be turned into Meta ads. It runs as a single Cloudflare Worker on the $5 plan.

"Runsheet" is a working name. It appears in `index.html`, `src/worker/auth.ts` and the app shell.

## Status

Early version. The tests run against stand-ins for each platform, and publishing with real accounts has not been confirmed yet. Start with a test account, and keep ad budgets small until you trust it.

## Run it locally

You need [Bun](https://bun.sh) and Node 22.19 or newer (`nvm use` picks Node 24 from `.nvmrc`).

```bash
git clone https://github.com/0xcucumbersalad/all-in-marketing.git
cd all-in-marketing
nvm use
bun install
bun run setup     # local secrets, database, sample posts
bun run dev       # http://localhost:5180
```

Sign in with `owner@runsheet.local` and `runsheet-local`. That login exists only in your local database.

The sample accounts are demos. They publish on schedule to a feed inside the app (`/demo-feed`), not to the internet. Put `#fail` in a post to rehearse a refusal, or `#timeout` to rehearse a dropped connection.

`bun run setup --reset` wipes the local data and starts again. `bun run test` and `bun run typecheck` check the code.

## Connect real accounts

Bluesky needs only an app password: open Accounts and connect it. X, Meta and Threads each need a developer app of your own. Open Settings, follow the steps there and paste its keys. [docs/connecting-accounts.md](docs/connecting-accounts.md) has the long version.

Instagram and Threads download media from a public address, so posts with media to those two work only from the deployed app.

## Deploy

```bash
bunx wrangler login
bunx wrangler d1 create all-in-marketing            # put the id in wrangler.jsonc
bunx wrangler r2 bucket create all-in-marketing-media
bunx wrangler queues create all-in-marketing-publish
```

Then set the secrets:

```bash
openssl rand -base64 32 | bunx wrangler secret put BETTER_AUTH_SECRET

openssl rand -base64 32                             # save this in a password manager, then paste it into the next one
bunx wrangler secret put ENCRYPTION_KEY

openssl rand -base64 24                             # same again; you need it once, to create the owner account
bunx wrangler secret put SETUP_CODE
```

Platform sign-ins and app keys are encrypted with `ENCRYPTION_KEY`. Without your copy, a lost key means adding the app keys again and reconnecting every account. Then:

```bash
bun run db:migrate:remote
bun run deploy
```

Open the address and create the owner account with your setup code. Runsheet remembers that address as its own; Settings can change it. Platform keys go in Settings too.

## What it costs

| | Included in the $5 plan each month | What this app uses |
|---|---|---|
| Requests | 10 million | One per minute for the schedule (about 44,000), plus your clicks. The app's own pages are static files, which are free. |
| Queue operations | 1 million | About 3 for each account a post goes to |
| D1 | 25 billion rows read, 50 million written, 5 GB | Far below |
| R2 media | Billed apart from the plan: 10 GB free, then about $0.015 to $0.0185 per GB | Your images and videos |

X charges for posting on top of that: $0.015 a post, or $0.20 if it contains a link, from prepaid credit. The composer shows the cost before you schedule. The other platforms do not charge for posting. Ads cost whatever budget you confirm.

Prices were checked in December 2026: [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/), [X](https://docs.x.com/x-api/getting-started/pricing).

## How a post goes out

1. Every minute a Cron Trigger claims the posts that are due and puts one job per account on a Queue.
2. A job claims its account's copy, sends it, and records the result. One account failing does not hold up the others.
3. If a platform is busy or down, the job retries with growing delays, up to five attempts.
4. If the connection drops at the moment of sending, nobody can know whether the post is live. The app does not send it again. It asks you to look, then you say which it was. (On Bluesky the app can look for itself, so it does.)

The code is mapped in [CLAUDE.md](CLAUDE.md).

## License

[MIT](LICENSE)
