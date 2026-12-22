# Inscription

A social platform for long-form writing: a proper text editor on one side, a calm place to read on the other.

**[Visit the site](https://inscription-social.vercel.app)**

![The Inscription feed](docs/images/feed.png)

## What it does

- **Writing:** a document tree with notes and `[[links]]`, page formats, revisions, scheduled publishing, and series
- **Reading:** themes and type controls, saved progress, bookmarks, reading lists, and full-text search
- **Community:** threaded comments with mentions, reactions, follows and notifications
- **Safety:** content warnings, blocking, muting, reports and a moderation queue

![The editor, with a novel's outline on the left](docs/images/editor.png)

## Engineering notes

- **A feed that explains itself.** Every ranked row says why it is there, and readers can see or erase the profile behind it. The ranking in `lib/rank.ts` is a pure function with no database, clock or randomness, so its rules can be tested exactly.
- **One definition of who can see what.** Blocks, mutes, drafts and unlisted posts are decided in `lib/visibility.ts`. A test fails if a content query skips it without saying why.
- **Real browser tests.** 905 unit and integration tests, plus Playwright checks for console errors, 320px layouts, reduced motion and accessibility on the production build.

Built with Next.js, React and TypeScript, on libSQL (SQLite locally, Turso in production).

## Run it

```bash
npm install
npm run seed    # sample writers and stories
npm run dev     # http://localhost:3000
```

Sign in locally as `mirevale` with the password `writeslowly`. `npm run reset` restores the sample data.

```bash
npm run gate    # typecheck, lint, tests, build, browser and accessibility checks
```

The browser tests use your installed Chrome and their own database. Migrations, scheduled jobs and backups are covered in [docs/operations.md](docs/operations.md).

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
