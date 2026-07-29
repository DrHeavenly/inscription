# Inscription — working rules

Baseline file. Edit freely as the project grows; everything here is the starting
position, not a settled contract.

## What this is

**Inscription** is a social writing platform: a forum where people publish blogs,
fiction, short stories, essays, and serialized work, and where readers respond in
threaded comments. Writers can turn comments off per piece, and can attach an
author's note — a description that sits above the work and is visually distinct
from it.

Half of the product is a writing tool. The other half is a place to be read. The
writing tool is the heart of it, and the social surfaces inherit its restraint
rather than becoming a conventional bright feed.

## The bar

Simple, sleek, modern, quiet. **Readability over flair, in every decision.** A
writer should be able to work in this for six hours without the interface asking
for attention once, and a reader should be able to fall into a story without the
platform standing between them and the prose.

## Design parameters

These are not suggestions. Match them exactly when adding anything.

### Themes

Five explicit themes, dark-first, chosen by the user. **Never** infer from
`prefers-color-scheme` — the theme is always a deliberate choice. Default is
Graphite. Tokens live in `app/globals.css`.

| token | Graphite (default) | Midnight | OLED | Paper | Sepia |
|---|---|---|---|---|---|
| `--bg` | `#1b1c1e` | `#16181d` | `#000000` | `#fafaf8` | `#f3ead7` |
| `--bg-panel` | `#232527` | `#1c1f26` | `#0d0d0d` | `#f1f1ee` | `#ebdfc4` |
| `--bg-active` | `#2e3033` | `#262a33` | `#1a1a1a` | `#e7e7e2` | `#e0d1ad` |
| `--text` | `#d6d7d9` | `#d7dae0` | `#c9c9c9` | `#1f1f1f` | `#43392a` |
| `--text-dim` | `#909398` | `#8a8f99` | `#7a7a7a` | `#6f6f6a` | `#857659` |
| `--accent` | `#9fb6d4` | `#7aa2f7` | `#8fa3bf` | `#4a6da7` | `#8c5a2e` |
| `--border` | `#323438` | `#2a2e37` | `#222222` | `#e2e2dd` | `#d8c8a4` |
| `--danger` | `#c96b6b` | `#e06c75` | `#b85c5c` | `#a94438` | `#a94438` |

There is exactly one accent per theme. Never introduce a second.

### Type

- All UI chrome: `system-ui, -apple-system, sans-serif` at `14px/1.5`.
- **The editor and the story body are the only serif surfaces.** That contrast is
  the core idea of the design — do not spread serif into the chrome, or sans into
  the prose.
- Section labels use one recipe everywhere: `11px`, `uppercase`,
  `letter-spacing: 0.08em`, `color: var(--text-dim)` (the `.label` class).
- Other sizes in play: `12px` metadata, `13px` nested items and chips, `15px`
  project name, `16px` doc title and modal headings.
- Reader-selectable faces are system/web-safe only — **nothing is downloaded**.
  Georgia, Garamond, Palatino, Baskerville, Times New Roman, Charter, System
  Sans, Monospace, plus a user-imported face under 2 MB.

### Components

- **The default button is a ghost** (`.ghost`): text only, `--text-dim`,
  `2px 8px`, `radius 4px`, no border and no fill at rest; on hover it fills
  `--bg-active` and brightens to `--text`.
- **A filled primary button appears only inside modals.** Nowhere else.
- **Chips select by outline and text colour, never a fill** (`.chip.on`).
- Radii: `3–4px` inline controls and list rows, `5–6px` selects and cards, `12px`
  every floating surface, `999px` chips, `2px` the manuscript page sheet.
- Streams are quiet rows separated by `--border` hairlines. **Not** elevated
  cards, and never a card grid with hover-lift.

### Motion

**There is exactly one transition in the product:**

```css
transition: opacity 140ms ease, transform 140ms ease, visibility 140ms ease;
```

Applied to drawers (in from 16px right), dropdowns (up from 6px below), and the
focus-mode bar (down from 8px up). **Nothing else animates. Hovers snap.** No
decorative motion, no skeleton shimmer, no gradients-for-vibes.

### Glass

Two tiers, behind `@supports (backdrop-filter)`:

- Fixed chrome (`.chrome`): `blur(8px)` over `0.94` opacity — barely there.
- Floating surfaces (`.glass`): `blur(16px) saturate(1.3)` over `0.80`, with a
  `--hair` border.
- **The editor is the one fully solid layer in the app.**

Anything `position: fixed` that is triggered from inside a `.chrome` bar **must**
be portalled to `document.body` — a backdrop-filter becomes the containing block
for fixed positioning and will clip the overlay to the bar. See
`components/reader.tsx` and `components/publish-modal.tsx`.

### Text editor rules

- **Templates set formatting only, never structure.** Novel (6×9), Manuscript
  (Letter), and Flow change the page, font, size, and leading. They must never
  generate title pages, running headers, chapter scaffolding, character sheets,
  or outlines.
- Documents and notes are the same type. A "folder" is just a document with
  children. Demoting a document to a note adopts its children into its parent
  rather than orphaning them.
- Feedback rules: transient state goes to the right-aligned save line
  (`…` → `Saved`). Blocking state goes to a modal. **There are no toasts.**

### Never add

Writing goals, streaks, badges, or any gamification. Vanity metrics beyond simple
counts. Illustrated empty states or onboarding cards. Toasts. Card grids with
hover-lift. Emoji-heavy UI. Rounded-pill filled buttons. Purple-to-blue
gradients. A second accent colour. Loading shimmer.

Empty states are one dim line of text (`No comments yet.`) and nothing more.

## Stack

Next.js App Router, React 19, TypeScript. SQLite through libSQL
(`@libsql/client`). Mutations are Server Actions in `app/actions.ts`; there is no
REST layer. Auth is `scrypt` plus an httpOnly session cookie.

**One client serves both environments.** With no `TURSO_DATABASE_URL` set,
`lib/db.ts` opens `file:data/inscription.db` on disk; on Vercel the same client talks to
Turso. Nothing above the data layer knows the difference, so local and production
never drift.

A serverless filesystem is ephemeral and unshared — writing SQLite to disk on
Vercel silently loses data. That is why the hosted database is remote, and why
`data/` is local development state only.

`all`/`one`/`run` are **async**. They copy each row into a plain object, because
driver rows are array-like and React refuses to pass them from Server Components
into Client Components. Query through those three helpers and both concerns stay
handled.

## Running it

```bash
npm install
npm run seed     # demo writers, pieces, comments, and one working project
npm run dev
```

Seeded accounts (`mirevale`, `j.oyelaran`, `tovey`, `anneke.ff`, `p.harrow`) all
use the password `writeslowly`. `npm run reset` wipes and reseeds.

The database lives in `data/` and is gitignored — it is local development state,
not something to commit.
