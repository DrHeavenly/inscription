# Operations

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

**Cadence.** Vercel's Hobby plan runs a cron at most once a day, so `vercel.json`
declares both jobs daily. Reader affinity is therefore as fresh as the last
sweep, and a scheduled piece publishes at the next sweep rather than at its own
minute. Both routes are idempotent, so an external scheduler can call them more
often without doubling work.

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

## Seeding a remote database

`npm run seed` refuses to fill a remote database unless `SEED_PASSWORD` is set,
because the default password for the sample accounts is public.
