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

Requirements: Node.js 24 (`.nvmrc`), npm.

```bash
npm install
cp .env.example .env.local   # fill in what you have; everything is optional for a first run
npm run dev                  # http://localhost:3000
```

Without `DATABASE_URL` the site still builds and serves public pages with empty states; without `STORE_URL` the
read model is stored as files under `.data/store/`. With a Postgres database:

```bash
npm run db:migrate           # applies drizzle/*.sql once each
npm run ingest               # one ingest cycle from the command line
```

The curated seed lists (sources, feeds, brand domains) are not part of this repository; register your own sources
in the `sources` table or through the ingest adapters.

Checks (all run in CI before a deploy):

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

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
| `infra/workers/mail` | Email Worker: test-inbox ingestion and owner notifications |
| `tests/` | Vitest suites, with fixtures taken from real public pages |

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
- Deploys are built in GitHub Actions and uploaded to the host as a prebuilt artifact; if that fails, a signed
  `workflow_run` webhook (`/api/hooks/github`) asks the host to build the commit itself.

## Workers

Each Worker under `infra/workers/*` is a standalone package (`npm install && npx wrangler deploy` inside its
folder). Configuration (`wrangler.toml`: account, bucket and email bindings) is environment-specific and not part of
this repository; secrets are set with `wrangler secret put`.

- **store** — binding `BUCKET` (an R2 bucket), secret `STORE_TOKEN`.
- **mail** — Email Routing for the test inbox, a `send_email` binding for owner notices, secrets
  `INBOX_INGEST_SECRET` and `MAIL_WORKER_TOKEN`, var `APP_URL`.

## Data and removal

PatronWire only records facts that creators and brands have published themselves, with a link to where they said it.
If something about you or your show is wrong or you want it removed, use https://patronwire.com/remove.
