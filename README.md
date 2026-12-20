# PatronWire

Sponsorship intelligence and alerts for independent creators. PatronWire reads public sources — podcast show
notes, newsletter archives, brands' own creator and affiliate program pages, pay-per-view campaign marketplaces and
hiring signals — and turns them into a de-duplicated brand graph and a library of programs you can apply to. It alerts
you (web push first, email as the fallback) when a brand starts paying creators your size.

Live site: https://patronwire.com

## How it works

- **Ingest → publish, every hour.** A single scheduled cycle (`src/lib/cycle.ts`) collects new evidence, matches
  alerts, then publishes a read-only snapshot of everything public to an object store. Every stage respects a
  deadline and every write is idempotent, so a cycle that runs out of time simply continues next hour.
- **Public pages never touch the database.** They render from the snapshot (Cloudflare R2 behind a small Worker,
  `infra/workers/store`), cached and revalidated by tag when a new snapshot lands. Only signed-in members and the
  scheduled jobs query Postgres.
- **Facts and links only.** Evidence snippets are short (≤ 280 characters) and always link back to the source.
  Sources respect robots.txt, identify themselves (`/bot`), are fetched one request per host at a time, and any source
  can be switched off with one flag. Wording is limited to "disclosed sponsorship" or "inferred sponsorship".
- **No personal contact data.** Only role addresses that brands publish on their own sites (partnerships@,
  creators@) are kept. Creator pages are `noindex`, and `/remove` requests are handled within 7 days.

## Stack

Next.js (App Router) · React · TypeScript · Tailwind CSS · Postgres + Drizzle · Clerk (auth) · Stripe (billing) ·
Resend (email) · Web Push · Cloudflare Workers + R2 · Vitest.

## Running it locally

Requirements: Node.js 24 (`.nvmrc`) and npm. A free Clerk application is the one thing you cannot skip: the root
layout mounts Clerk's provider, so the site does not build or render without `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`.

```bash
npm ci                              # exact versions from package-lock.json
cp .env.example .env.local          # then fill in the two Clerk keys; everything else can wait
npx tsx scripts/rm-fixture.ts       # optional: write a clearly fake demo read model to .data/store/
npm run dev                         # http://localhost:3000
```

With only the Clerk keys set, public pages read the snapshot from `.data/store/` and show empty states until you run
the demo fixture above or a real ingest cycle. Add services as you need them:

| To get | Set | Without it |
| --- | --- | --- |
| The site at all | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | No build, no render |
| Sign-in, dashboard, checkout, admin, member APIs | `CLERK_SECRET_KEY` | No sign-in, and nothing behind it works |
| Members, alerts, ingest, admin data | `DATABASE_URL` (Postgres), then `npm run db:migrate` | Public pages render from the snapshot; nothing is stored |
| A shared snapshot store | `STORE_URL`, `STORE_TOKEN` (the `infra/workers/store` Worker) | Snapshot files under `.data/store/` |
| The scheduled cycles (`/api/cron/*`) and deep health | `CRON_SECRET` | Every cron call is refused |
| Paid plans | `STRIPE_ORG_API` (+ `STRIPE_CONTEXT` for an organization key), `STRIPE_WEBHOOK_SECRET`, the six `STRIPE_PRICE_*` ids | Billing routes answer 503 |
| Promotion codes at checkout | `STRIPE_PROMO_CODES` | No code is accepted |
| Alert, digest and system email | `RESEND_API_KEY`, `ALERTS_FROM`, `OWNER_EMAIL` | No email is sent |
| One-click unsubscribe links | `UNSUBSCRIBE_SECRET` | Emails carry only a `mailto:` unsubscribe |
| Web push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (`npx web-push generate-vapid-keys`) | Push is off |
| The operations console | `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET`, or `ADMIN_EMAILS` for signed-in accounts | `/admin` cannot be opened |
| Search indexing | `NEXT_PUBLIC_INDEXABLE=1` | robots.txt disallows everything and pages are `noindex` |
| YouTube as a source | `YOUTUBE_API_KEY` | The YouTube module is completely off |
| The daily Search Console pull | `GOOGLE_SERVICE_ACCOUNT_B64` | The pull is skipped |
| IndexNow pings | `INDEXNOW_KEY` | No pings |
| Analytics | `NEXT_PUBLIC_FLOWGLANCE_KEY` | No analytics script loads |

`.env.example` describes every variable. `GET /api/health` names any variable a production deployment still misses
(names only, never values).

Commands that exist in this repository:

```bash
npm run dev            # development server
npm run build          # applies pending migrations when DATABASE_URL is set, then builds
npm run start          # serve the build
npm run typecheck      # tsc --noEmit
npm run lint           # eslint
npm test               # vitest
npm run db:migrate     # apply drizzle/*.sql, once each
npm run db:generate    # generate a migration from src/lib/db/schema.ts
npm run ingest:dry     # fetch a few public feeds and print what the detector would store; writes nothing
```

`package.json` also names `seed`, `seed:check` and `smoke`. Their scripts — the loader for the curated seed lists and
the release smoke suite — are not part of this repository, and neither are the full seed lists: `data/seeds/` holds a
small sample so the app builds, tests and runs. Register your own sources in the `sources` table or through the
ingest adapters.

## Layout

| Path | What lives there |
| --- | --- |
| `src/app` | Routes: public pages, member dashboard, `/admin`, API routes (`/api/*`) |
| `src/lib/intel` | Source adapters, sponsorship detection, entity resolution, taxonomy |
| `src/lib/readmodel` | The public snapshot contract (`types.ts`), store client and publisher |
| `src/lib/alerts`, `src/lib/push` | Alert matching and delivery |
| `src/lib/admin` | Operations console: health, queries, review actions |
| `drizzle/` | SQL migrations |
| `infra/workers/store` | R2 gateway Worker (bearer-token GET/PUT/DELETE/list) |
| `infra/workers/mail` | Email Worker: test-inbox ingestion, owner notifications, on-demand health probe |
| `.github/workflows/health.yml` | Hourly uptime check of the live site (the only workflow in the public repository) |
| `tests/` | Vitest suites. Fixtures are small excerpts of real public pages; whole captured pages are not published |

## Operations

- `/admin` — health of the store, the database and the hourly/daily/weekly cycles; error inbox; pipeline runs; review
  queues (new brand domains, creator programs, disputed sponsorships); source switches; users; contact and removal
  requests; deliverability inbox; logs.
  Every console page and every admin query checks the admin session itself (not only the layout or the proxy).
- `/api/health` checks configuration and the object store without touching the database; `?deep=1` (authorized
  callers only) adds the database, cycle heartbeats, open errors and missing recommended variables.
- Errors that anonymous traffic can trigger (browser reports to `/api/errors`, server errors while rendering public
  pages) never write the database directly: they are counted in memory and batched into the object store
  (`ops/errors/pending/`), then folded into the error inbox by the daily cycle or when an admin opens it. Forms that
  must store something (contact, removal requests, admin sign-in) check an in-memory limit before the shared
  Postgres one, so a refused request never reaches the database.
- Production is deployed from CI only. The workflow runs the type check, the lint and the unit tests, builds, and
  uploads the prebuilt output to the host; a failed check deploys nothing. Pull requests get a preview deployment
  built the same way, without a database. When CI cannot run at all, a signed `workflow_run` webhook
  (`/api/hooks/github`) asks the host to build the commit itself. The deploy workflow is not part of this repository.
- Uptime is watched from outside the host by the public repository's one workflow, `.github/workflows/health.yml`: every hour
  it calls `/api/health` (no credentials, no database query) and fails when the answer is not HTTP 200 with
  `"ok": true`. With the repository secrets `MAIL_WORKER_URL` and `MAIL_WORKER_TOKEN` set it also emails the owner
  through the mail Worker: when the site goes down, about every 6 hours while it stays down, and when it is back.
  In a clone, point `HEALTH_URL` in that file at your own deployment or delete the workflow.

## Workers

Each Worker under `infra/workers/*` is a standalone package (`npm ci && npx wrangler deploy` inside its folder).
Configuration (`wrangler.toml`: account, bucket and email bindings) is environment-specific and not part of this
repository; secrets are set with `wrangler secret put`.

- **store** — binding `BUCKET` (an R2 bucket), secret `STORE_TOKEN`.
- **mail** — Email Routing for the test inbox; a `send_email` binding `OWNER_MAIL` for owner notices; vars `APP_URL`
  and `OWNER_EMAIL`; secrets `INBOX_INGEST_SECRET` and `MAIL_WORKER_TOKEN`. `POST /notify` (bearer) sends an owner
  notice; `POST /probe` runs a health probe on demand. A cron trigger is optional and none is assumed; if you add
  one, also bind an R2 bucket as `STATE` so the probe remembers an outage between runs.

## Data and removal

PatronWire only records facts that creators and brands have published themselves, with a link to where they said it.
If something about you or your show is wrong or you want it removed, use https://patronwire.com/remove.
