# Agent guide

These instructions apply to every agent working in this repository.

## Product

Inscription is a social platform for long-form writing. Its core surfaces are
the feed (`/`), text editor (`/write`), stories (`/s/[id]`), comments, profiles,
publishing, series (`/series/[id]`), reader-curated reading lists
(`/list/[id]`), notifications (`/notifications`), and the reader's own library
(`/library`).

Prioritize calm reading, focused writing, and thoughtful discussion. Preserve
existing functionality unless the task explicitly changes it.

## Commands

```bash
npm run dev
npm run build
npm run seed            # adds examples only when the database is empty
npm run reset           # destroys and recreates local example data
npm run migrate         # applies pending migrations
npm run migrate:status  # reports schema version and drift, changes nothing
npm run typecheck
npm run lint
npm test
npm run gate            # typecheck + lint + test + build + e2e + a11y
npm run test:e2e        # Playwright, against the production build
npm run test:a11y       # axe on every route
```

Run `npm run gate` before handing off code changes.

## Architecture

- Next.js App Router, React, TypeScript.
- Server Actions live in `app/actions.ts`; there is no REST API.
- `lib/db.ts` uses local libSQL in development and Turso on Vercel.
- The schema lives in `migrations/NNNN_name.sql`, forward-only and numbered.
  `lib/migrate.ts` applies pending files on the first database call of a
  process, one transaction each. Never edit a migration that has landed; add
  the next one. Never write a column in the same deploy that adds it.
- Tests are `vitest`, under `test/`. Integration tests take their own database
  through `withTestDb()` rather than sharing the process client.
- Auth uses `scrypt` and an HTTP-only session cookie.
- Formatting preferences are device-local.
- `lib/reading-signal.ts` is the only producer of reading events. `classify()`
  is the single definition of what a read is; anything that needs to know —
  the capture path, the library, the ranker — imports it rather than restating
  a threshold.

## Invariants

- Recheck authentication and ownership in every mutation.
- Drafts are author-only; unlisted posts require their URL.
- Reading is never recorded anonymously, and never for an author reading their
  own work. A reader's history and progress are visible only to that reader.
- Escape input before rendering Markdown; never allow raw HTML.
- Keep database rows plain before passing them to Client Components.
- `now()` from `lib/db.ts` is the clock, in pages as well as in queries. Never
  `Date.now()` in server code: `__setNow()` is how a test pins time, and a page
  that reads the wall clock directly cannot be tested against a fixed one. The
  single exception is `lib/migrate.ts`, which `db()` awaits before it will hand
  anything a client and so cannot import the seam without closing a cycle; it
  stamps only `schema_migrations.applied_at`, which nothing renders or filters
  on.
- `lib/rank.ts` is a pure function and that is an invariant, not a preference:
  no `lib/db` import, no `async` export, no clock read, no randomness. The
  instant arrives as an argument. A fix that reaches for the database from
  inside it is not a fix — move the fetch into `lib/candidates.ts` instead.
- The serial rules are decided in exactly one place, `serialGate()` in
  `lib/rank.ts`: mid-part surfaces nothing from that series, past the frontier
  surfaces only part *n+1*, untouched surfaces only part 1. `lib/candidates.ts`
  resolves *which* part is next against the corpus and hands it in; it does not
  re-decide the rule. Restating either half elsewhere is how invariants 6 and 7
  drift apart.
- No correlated subqueries in the candidate queries. That is what `post_stats`
  and `FEED_SELECT` exist for; `POST_SELECT` carries two and is for one piece at
  its own URL.
- Every ranked row carries a non-empty "why" line, and `Following` and `Latest`
  are never ranked. Both are promises to the reader, not optimisations.
- Keep local databases, credentials, and `.env` files out of Git.
- Never use an ephemeral filesystem database on Vercel.

## Interface

- Use the tokens and shared classes in `app/globals.css`.
- The system is "rubric": ink on a warm, uncoated page. Grounds, hairlines and
  labels come from one warm neutral ramp. Colour is semantic, never
  decorative — `--accent` (rubric red) for interaction, the current place and
  the wordmark's initial; `--ember` (ochre) for work in progress; `--danger`
  for loss, always paired with a word. Every border, hover, divider and inset
  comes from `--rule`, `--rule-strong` or `--hover`, and `--text-ghost` is the
  ramp's 3:1 step for a control's own boundary.
- Three themes: `paper` (Vellum, the default), `dusk` (Lamplight) and `oled`
  (Night). The ids are stored preferences; do not rename them.
- No raw hex or `rgba()` outside the `:root` / `[data-theme]` blocks.
- Border radius is 0 everywhere except the 1px on the shared focus ring.
- Four faces, one job each: Newsreader (`--font-serif`) for prose, Instrument
  Serif (`--font-display`) for titles and figures and never below 1.5rem,
  Instrument Sans (`--font-sans`) for interface, Plex Mono (`--font-mono`) for
  folios, counts, dates and small tracked labels.
- Every reading-side page hangs under `<SiteHeader>` from
  `components/site-header.tsx`; pass page-specific controls as children rather
  than writing a new header.
- Favor quiet rows and restrained surfaces over dashboard card grids.
- Avoid gamification, streaks, vanity metrics, decorative animation, excessive
  gradients, emoji-heavy UI, and toast notifications.
- Empty states should be brief text, not illustrations or onboarding panels.
- Editor templates change formatting only, never document structure.
- Portal fixed overlays triggered inside `.chrome` or `.masthead` to
  `document.body`.

## A note on the `§` references in comments

Comments throughout `lib/`, `app/`, `components/` and `test/` cite section
numbers — `§4.2`, `§3.8`, `§2.5`. They come from the build brief this codebase
was written against, which is no longer in the repo. They are provenance, not
pointers: every one of them sits beside a comment that states the reasoning in
full, because a decision explained only by a citation is a decision nobody can
review. Read them as "this was a deliberate requirement, and here is why",
and do not add new ones.

## Scope

Uploads, direct messages, live, monetization, and co-authorship are out of
scope. Do not imply otherwise. Tag *following* does not exist — `/t/[tag]`
offers muting, which `mutes(kind='tag')` already supports; following a tag would
need its own table and a place in the ranker.

Implemented: notifications, mentions, series follows, reading lists,
`/series/[id]`, `/list/[id]`, profile tabs, full-text search, scheduled
publishing, and `/studio`'s author analytics.

Search is two things on one page, deliberately. `discover()` in `lib/posts.ts`
matches titles, handles, forms and tags and never reads a body — the fast "find
me that writer" box. `lib/search.ts` is FTS5 over bodies and comments, for
someone chasing a half-remembered sentence. The index is written from
application code on the paths that write the row, not by a trigger, because
`lib/migrate.ts` splits on semicolons and cannot parse a `BEGIN … END` body; a
forgotten call is a thing a test catches, and `rebuildIndex()` from the cron is
the backstop. The index stores drafts so a rebuild is one statement, but
`searchPosts()` composes the ordinary listing scope, so search reaches public,
published writing only — an unlisted piece must never appear, and a writer
cannot search their own drafts either.

`/studio` shows reads, finishes, finish rate, replies and the three reactions,
per piece and in total. It deliberately has no follower-growth chart, no
engagement rate and no best-time-to-post: a number that describes what happened
is craft, and a number that tells a writer what to do next changes what they
write.

Scheduled publishing is `posts.publish_at` plus `/api/cron/publish` every five
minutes. Only a draft may carry a time. The flip sets `visibility` and
`published_at` together — a public row with a null `published_at` is invisible
to every list in the app — and is guarded on the same conditions it selected on,
so two overlapping runs cannot publish or announce one piece twice.

Safety is implemented: content warnings, reports and `/studio/moderation`,
blocking, and muting. `lib/visibility.ts` is the single definition of what a
reader may see — every query returning a list of posts or comments composes
`postScope()` or `commentScope()` from it, and a query that neither composes a
scope nor carries an `unscoped:` annotation fails
`test/unit/visibility-seam.test.ts`. A query that lists *people* rather than
content composes `notBlocked()` against whichever column names them; the seam
test checks a whole exported function, so a function holding more than one
query is one to read rather than to trust it about. Blocking is the hard
control and its effect is symmetric; muting is soft and never affects direct
navigation.

Notifications answer to a closed vocabulary. `lib/notifications.ts` is the only
writer of that table, `NOTIFICATION_KINDS` is the whole of what may be written,
and a reaction or a new follower has no kind to be written as — adding one means
adding a word to that list in front of a reviewer. `notify()` refuses a row
across a block and `inbox()` filters the actor again on the way out, so a block
filed later retires the notifications that preceded it.

The affinity feed is implemented. `lib/rank.ts` is a pure function — profile,
candidates, clock, config in; an ordered page out — and it never touches the
database. `lib/candidates.ts` is the half that fetches: four quota'd pools
composing `lib/visibility.ts`, joined to `post_stats` rather than counting per
row, and it never scores. Every coefficient, weight, half-life and quota is
fixed; change one only against the fixture harness, never by feel.
`/api/cron/affinity` recomputes `post_stats` and each active reader's profile,
prunes `reading_events` at 180 days and `feed_seen` at 24 hours, and no read
path recomputes anything.

`For you` is ranked; `Following` and `Latest` are chronological and are never
ranked, whatever the profile says — that is a promise to the reader, not an
optimisation. Every ranked row carries its own "why" line, which is what makes
the ranking defensible, and the row's overflow menu is where a reader mutes a
tag or an author, or dismisses a piece. **The ranker optimizes for what a
reader will finish and be glad they read, and never for time-on-site, session
count, or return frequency.** No term rewards a post for being provocative,
`finish_rate` outweighs reaction count because reactions are farmable and
finishing is not, there are no re-engagement notifications, and there is no
autoplay-equivalent: no infinite scroll, and nothing auto-appends after a piece
ends.

What the feed still does not have, so nobody rediscovers it as a bug. There is
no impressions table, so there is no click-through rate and "shown but never
opened" is not a signal — do not fabricate one. `reactions` carries no
timestamp, so a tap is dated at the reader's first sitting with the piece and a
tap on something read weeks ago is never scored; the repair is a `created_at`
column plus an index on `reactions(user_id)`, in one migration. The pools are
cached through `unstable_cache` rather than the `use cache` directive, which
this build does not enable — same incremental cache, stable API, one helper to
change if the flag is ever turned on. §3.6's mitigation (c), per-day rollups,
is documented and deliberately not built; the recompute is incremental from a
per-reader watermark, but the *selection* of who to recompute still scans, and
that is what (c) is for. The 400ms p95 budget is stated at 10k users and 100k
posts and has never been measured at that scale.

Auth hardening: sessions carry `expires_at`, `last_seen_at` and `user_agent`,
expire 90 days after last use, and rotate on password change and recovery.
`lib/ratelimit.ts` is the one limiter — `signIn`, `signUp`, `resetPassword`,
`addComment` and `submitReport` pass through it.

The editor is a controlled `<textarea>` and stays one. Not a style preference: a
rich-text library reintroduces an HTML document model, and `lib/markdown.ts` is
escape-first by construction, which is what satisfies the no-raw-HTML invariant
above. The editor improves through selection manipulation, keybindings and
autosave.

Its persistence is three tiers — memory, a `localStorage` mirror on a 300ms
debounce, and the server at 1200ms idle or every 30s of unbroken typing — and
the rules that keep them honest were each written after a way of losing words
was found. A save is never reported as saved before the server says so. The
mirror is retired only by `clearDraftIfMatches()`, because the key carries no tab
identity and another window's unsaved paragraph may be sitting in it. A
truncated save keeps the mirror, which is then the only copy of the tail.
Recovery compares `docs.version`, never two clocks, since a laptop running slow
silently had no crash recovery at all. A conflict whose server body equals what
this client sent is an acknowledgement that went missing, not a conflict, and
absorbing it is what stops "use the other version" from deleting newer text. A
failed mirror write keeps its predecessor. `truncated`, the checkpoint clock and
the conflict bar are per document, because one document's save must not retract
another's notice.
