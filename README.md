# Inscription

A social writing platform with a focused text editor, long-form reading,
publishing, series, reactions, follows, threaded comments with mentions,
notifications, reader-curated reading lists, and a private library of
bookmarks, reading progress and reading history. Content warnings, reporting,
blocking and muting are built in.

The feed has three tabs. `For you` is ranked from what a reader reads, finishes,
saves and replies to, and every row on it carries a line saying why it is there.
`Following` and `Latest` are chronological and are never ranked. `/account`
shows the reader the profile the ranking is built from, with a button that
erases it.

## Local development

```bash
npm install
npm run seed
npm run dev
```

Open <http://localhost:3000>. Seeded handles use password `writeslowly`.
`npm run reset` replaces local data with the examples.

## Checks

```bash
npm run gate   # typecheck + lint + test + build + e2e + a11y
```

The browser tiers run against the production build on their own seeded database
(`data/e2e.db`), never the one development uses — the suite signs in repeatedly
and the rate limiter is real, so sharing a database locked the developer out.
They use the Chrome already installed; set `CI=1` to use Playwright's pinned
build instead.

## Schema changes

Migrations are forward-only and numbered. Add `migrations/NNNN_name.sql`, never
edit one that has landed, and never write a column in the same deploy that adds
it. `lib/migrate.ts` applies pending files on the first database call of a
process; `npm run migrate:status` reports where a database stands.

## Production

Vercel requires `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, with Preview and
Production pointed at **separate** databases. Local development uses the
gitignored `data/inscription.db`; leave both variables unset locally, because
`lib/db.ts` prefers the remote URL whenever it is set and Next loads
`.env.local` for `dev`, `build` and `start`. `npm run migrate` prints the
database it is about to touch, and marks a remote one.

## Scheduled work

Every mutation is a Server Action. The three exceptions are HTTP endpoints only
because a scheduler and a monitor have no session to act under:

- `GET /api/cron/affinity` — daily, declared in `vercel.json`.
  It recomputes `post_stats` for the pieces touched since its last run, brings
  each reader's affinity and profile up to the last closed hour, and prunes
  reading events past 180 days and feed dedup past 24 hours. It requires
  `Authorization: Bearer $CRON_SECRET` and answers 401 without it, 503 when the
  deployment has no secret configured.
- `GET /api/cron/publish` — daily, declared in `vercel.json`. It publishes drafts whose
  `publish_at` has passed, indexes them for search, and tells the author and
  their followers. Guarded on the same conditions it selected on, so two
  overlapping runs publish and announce a piece once. Same secret, same answers.
- `GET /api/health` — public. Database ping latency and the deployed commit,
  and nothing else.

The affinity job is incremental: each reader carries a `last_processed_at`
watermark and only the hours that have closed since it are folded in. Running
the route twice inside one hour is safe and does nothing the first run did.

**Cadence, and a plan limit.** Vercel's Hobby plan runs a cron at most once a
day, so `vercel.json` declares both jobs daily. That is below what the product
wants — §3.6 asks for an affinity refresh every fifteen minutes, and a piece
scheduled for 09:00 should not wait for tomorrow's sweep — but it is the most
Hobby allows, and it needs no setup beyond `CRON_SECRET` on the deployment.

A GitHub Actions workflow used to call the same two endpoints every fifteen
minutes; it was removed because it needs repository secrets that were never set
and failed noisily without them. Both routes are idempotent, so any external
scheduler can hit them on top of Vercel's without doubling work. On a Pro plan,
put the real schedules directly in `vercel.json`.

Until one of those is running: `post_stats` and every reader's affinity are only
as fresh as the last sweep, and a scheduled piece publishes at the next sweep
rather than at its own minute.

## Backup and restore

Take a backup before any migration reaches production:

```bash
TURSO_DATABASE_URL=… TURSO_AUTH_TOKEN=… npm run backup
```

It writes plain SQL — schema, then rows, then indexes — to
`data/backups/remote-<timestamp>.sql`. Restore it anywhere:

```bash
npm run backup -- --restore data/backups/remote-….sql --into file:data/check.db
```

Restore replays with foreign keys disabled and then runs `PRAGMA
foreign_key_check`, so a restore that reports violations has genuinely failed
rather than quietly half-succeeded. Verify a backup by restoring it to a scratch
file and comparing row counts against the source before trusting it.

## Code map

- `app/`: routes and Server Actions
- `app/explore/`, `app/t/[tag]/`: the tag directory and a single tag
- `app/studio/`: the writer's own figures, and the moderation queue
- `app/library/`: the reader's own shelves — progress, bookmarks, lists, history
- `app/series/[id]/`, `app/list/[id]/`: a work and a reader's shelf of works
- `app/notifications/`: the inbox, grouped by day
- `app/studio/moderation/`: the report queue, gated on `users.is_moderator`
- `components/`: shared interface
- `lib/`: database, migrations, auth, queries, Markdown, formatting
- `lib/visibility.ts`: the one definition of what a reader may see — blocks,
  mutes, and the draft/unlisted rules, composed into every list query
- `lib/notifications.ts`: the only writer of the notifications table, and the
  closed vocabulary of what may be written to it
- `lib/reading-signal.ts`: the reading beacon and the one definition of a read
- `lib/search.ts`: FTS5 over bodies and comments, and the index the write paths
  maintain
- `lib/draft-store.ts`: the editor's `localStorage` mirror, and the only part of
  its three tiers that a test can hold still without a DOM
- `lib/studio.ts`: a writer's own figures, read from `post_stats`
- `lib/rank.ts`: the pure ranking function — no database, no clock, and the one
  place the serial rules are decided
- `lib/candidates.ts`: the other half — the four quota'd candidate pools, the
  serial continuations no pool window can reach, the per-reader hard filters,
  the assembly of every feed tab, and the taste mirror `/account` draws
- `lib/affinity.ts`: the reading ledger turned into decayed taste, and the
  scalars in `reader_profile`
- `lib/post-stats.ts`: the denormalized quality signals the feed joins
- `lib/prefs.ts`: device-local formatting and the reader's remembered feed tab
- `lib/library.ts`: the queries behind `/library`, each scoped to one reader
- `lib/series.ts`, `lib/lists.ts`: series and reading-list queries
- `lib/ratelimit.ts`: the fixed-window counter behind sign-in, sign-up,
  password reset, commenting and reporting
- `migrations/`: numbered schema changes
- `test/`: unit and integration suites
- `test/e2e/`: Playwright — console cleanliness, 320px, reduced motion, axe
- `scripts/seed.ts`: example content

See `AGENTS.md` before making changes.
