# Runsheet (all-in-marketing)

Write a post once, adjust it per platform, schedule it, and it goes out on every chosen account. One Cloudflare Worker on the $5 plan: React SPA from static assets, Hono API, D1, R2, one Queue, one Cron Trigger.

## Run

Node 24 (`nvm use`), Bun as package manager. `bun install && bun run setup && bun run dev`, then http://localhost:5180. `bun run typecheck`, `bun run test`. `PORT=5190` for `setup` and `dev` runs a second copy.

## Map

- `src/shared/` runs on both sides. `contract.ts` is the API (zod schemas and types), `platforms/*.ts` each platform's limits, `validate.ts` the checks.
- `src/worker/` `app.ts` wires routes; `routes/` HTTP; `publish/` dispatch, queue consumer, status roll-up; `platforms/` one adapter per platform behind `PlatformAdapter`; `connect/` one sign-in per provider behind `OAuthProvider`.
- `src/app/` `pages/`, `components/ui/` primitives, `lib/api.ts` every call and query key, `lib/status.ts` the words and colours for state, `styles.css` tokens and the visual rules.

## Rules that matter

- **Never post twice.** A target is claimed with a conditional UPDATE before anything is sent. If the request that makes a post public gets no clear answer, throw `PlatformError` with `delivered: 'maybe'`; the target becomes `unknown` and only a person can resolve it.
- **Text shown to people** says what happened and what to do next, in plain words. Throw `HttpError` from routes and `PlatformError` from adapters; both messages are shown as is.
- **Secrets.** Credentials are stored only through `encryptJson`. Never log or return tokens. Tokens go in headers or bodies, not URLs, where the platform allows it.
- **App keys and address** are set on the Settings screen. Code that talks to a platform gets its `env` from `withSettings` or behind `applySettings` (`lib/settings.ts`), never straight from the Worker.
- **Memory.** 128 MB per isolate. Stream media or read it in parts.
- D1 allows 100 bound parameters per query: use `inList`, not `inArray`.
- No request state in module scope.

## Interface

Colour means state only (see the top of `styles.css`). Use the tokens, the `components/ui` primitives and `lib/status`; do not add one-off colours, shadows, gradients, all-caps labels, middle-dot separators, or arrows in link text. Sentence case. A button names what it does and the toast repeats it: "Schedule post", then "Post scheduled". Every screen needs loading, empty, error and phone-width states, full keyboard use, and real labels.
