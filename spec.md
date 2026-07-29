# Inscription — specification

Baseline. This describes what exists today and the shape it should keep. Extend
it as features land; treat anything under "Open" as undecided rather than agreed.

## Goal

A social writing sharing site. People publish writing of any kind — blogs,
fiction, short stories, essays, serialized novels — to a shared public forum, and
readers respond in threaded comments.

Three things distinguish it from a generic posting platform:

1. **The writing tool is first-class.** A real text editor with a document tree,
   page formats, and typographic control, not a single text box.
2. **The author controls the conversation.** Comments can be turned off per
   piece, and that reads as a deliberate authorial choice, not an error.
3. **Reading is designed for.** The reader gets the same typographic control the
   writer has — theme, face, size, leading, measure, paragraph style.

## Screens

### Feed (`/`)

Three columns: `240px | 1fr | 260px`, collapsing to one below 1080px.

- **Left:** wordmark, Following / Latest / Top, genre list, tag chips, and a
  footer with the text editor, profile, appearance, and session.
- **Centre:** a sticky filter bar (genre, length, active tag, Write) over a
  stream of entries. Each entry: serif title, author, series position, relative
  date, two-line serif excerpt, genre and tag chips, word count, reading time,
  and either a comment count or "Comments off".
- **Right:** trending tags and recent activity.

Filters compose — changing one preserves the others. Sorting and filtering live
in the chrome, never in the stream.

### Story (`/s/[id]`)

A centred serif measure on the theme background.

Above the text: series position, title, author line with avatar, publish date,
word count, reading time, and the **author's note** — collapsible, in a bordered
block on `--bg-panel`, visually distinct from the story.

Below: previous/next chapter navigation, reactions, genre and tags, then the
first two comment threads with a link to the whole thread.

The `Aa` control opens the reading drawer. `Chapters` opens a jump menu for
serialized work. The author additionally sees `Post settings`.

### Comments (`/s/[id]/comments`)

The full thread at `max-width: 720px`. Replies nest with a `1px` left rule and
`14px` of padding — depth is indicated, not indented into a corner. Avatar size
steps down `24 → 22 → 20` with depth.

Three states:

- **Active** — the thread, with a reply box at top.
- **Empty** — a compose box and one dim line: "No comments yet."
- **Off** — "The author has comments closed on this piece.", an explanation, and
  routes to react or visit the profile. This must never read as an error.

### Text editor (`/write`)

Three columns: `240px | 1fr | 260px`.

- **Left:** inline-editable project title with rolled-up word count, a project
  switcher when there is more than one, a **Content** tree, a **Notes** list, and
  a footer with Settings / Info / File.
  - The tree is drag-reorderable with three drop zones per row — top 25% before,
    bottom 25% after, middle 50% nest — rendered as `inset 0 2px 0 var(--accent)`
    rules. Collapsible; `14px` indent per level. A move that would nest a
    document inside its own subtree is refused.
- **Doc bar:** borderless `600 16px` title, word count, then Move to Notes /
  + Subdoc / Preview / Publish… / Focus / Delete / Profile.
- **Editor:** a serif writing surface on the page sheet, `40vh` of bottom padding
  so the active line can sit mid-screen. Markdown is the storage format;
  `Preview` renders it in place. `[[` opens link autocomplete over document
  titles (`↑↓` navigate, `↵`/`Tab` accept, `Esc` dismiss).
- **Right:** backlinks — every document containing `[[this title]]`, as a bold
  `12px` source title over a dim one-line snippet.
- **Save:** debounced 500ms, `…` then `Saved`, right-aligned under the sheet.
- **Focus mode:** collapses to one column and hides both panels and the bar; the
  bar returns when the pointer nears the top edge.

**File menu:** Export JSON, Import JSON, Compile to Markdown, New project, Delete
project. Import replaces the current project's contents and remaps every id.

### Format drawer

`280px`, full height, `border-radius: 12px 0 0 12px` — only the inward corners
round, because rounding at the viewport edge notches the page background and
reads as a glitch.

Theme chips, font select plus import, three sliders (text size 12–28px, line
height 1.2–2.5, line width 40–100ch — the last only in Flow), paragraph chips
(Spaced / Indented), and the template cards:

| Template | Page | Margins | Type |
|---|---|---|---|
| Novel (6×9) | 576px | 72px | Garamond 17px / 1.6 |
| Manuscript (Letter) | 816px | 96px | Times 16px / 2.2 |
| Flow | none | 48px 24px | Georgia 17px / 1.7 |

In a page template the editor gutter is `--bg-panel` and a `--bg` sheet floats on
it with a `1px` border, `2px` radius, and `0 8px 32px` shadow. Flow has no sheet.

The same drawer serves reading (`Aa`), minus templates.

### Profile (`/u/[handle]`)

Avatar, handle, bio, and follower / word / piece counts. Tabs: Published,
Series, Drafts (owner only), Activity. Work is listed as the same quiet rows the
feed uses. Follow and Publish live in the chrome.

### Publish modal

`max-width: 440px`, glass, `12px` radius. Title, the piece (editable only when
publishing from the profile — from the text editor the body comes from the open
document), genre, up to 8 tags, author's note, comments on/off, visibility
(public / unlisted / draft), and standalone vs. part of a series — where a series
can be joined or started. Cancel is a ghost; Publish is the filled primary.

## Data model

`users`, `sessions`, `follows`, `series`, `posts`, `post_tags`, `comments`,
`reactions`, `projects`, `docs`, `prefs`. Schema in `lib/db.ts`, applied on first
connection so a fresh database needs no migration step.

Notes:

- `posts.visibility` is `public | unlisted | draft`. Drafts have a null
  `published_at` and are visible only to their author.
- `posts.comments_enabled` is per piece and editable after publishing.
- `docs.is_note` distinguishes the Content tree from Notes; `parent_id` nests
  within Content. A note has no parent.
- Reactions are `held | beautiful | think`, one row per user per kind.
- Reading and format preferences are client-side (`localStorage`, `inscription:prefs`).
  They belong to the device, not the account.

## Behaviour rules

- Word count strips markdown, wiki-link syntax, and code fences before counting.
- Reading time is `max(1, round(words / 238))`.
- Relative time is computed against a timestamp passed down from the server so
  it renders identically on both sides.
- Markdown is a deliberately small subset: `#`/`##`/`###`, `**bold**`,
  `*italic*`, `` `code` ``, `>` quote, `-`/`1.` lists, `---`, and `[[links]]`.
  **All input is escaped before parsing; no raw HTML passes through.**
- Every mutation re-checks ownership server-side. Client state is never trusted.

## Open

Not yet decided, and deliberately unbuilt:

- Avatar images and uploads — avatars are currently plain tinted circles.
- Direct messages. The profile has no Message affordance for this reason.
- Notifications beyond the feed's activity rail.
- Full-text search. Tags, genres, and backlinks are the only find affordances.
- Moderation, reporting, and blocking.
- Whether reading preferences should follow the account instead of the device.
