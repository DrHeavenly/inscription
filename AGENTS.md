# Agent guide

These instructions apply to every agent working in this repository.

## Product

Inscription is a social platform for long-form writing. Its core surfaces are
the feed (`/`), text editor (`/write`), stories (`/s/[id]`), comments, profiles,
and publishing.

Prioritize calm reading, focused writing, and thoughtful discussion. Preserve
existing functionality unless the task explicitly changes it.

## Commands

```bash
npm run dev
npm run build
npm run seed   # adds examples only when the database is empty
npm run reset  # destroys and recreates local example data
```

Run `npm run build` before handing off code changes.

## Architecture

- Next.js App Router, React, TypeScript.
- Server Actions live in `app/actions.ts`; there is no REST API.
- `lib/db.ts` uses local libSQL in development and Turso on Vercel.
- The schema is created automatically in `lib/db.ts`.
- Auth uses `scrypt` and an HTTP-only session cookie.
- Formatting preferences are device-local.

## Invariants

- Recheck authentication and ownership in every mutation.
- Drafts are author-only; unlisted posts require their URL.
- Escape input before rendering Markdown; never allow raw HTML.
- Keep database rows plain before passing them to Client Components.
- Keep local databases, credentials, and `.env` files out of Git.
- Never use an ephemeral filesystem database on Vercel.

## Interface

- Use the tokens and shared classes in `app/globals.css`.
- Keep the warm, editorial, social-adjacent visual language.
- Prose is serif; interface text is sans-serif.
- Favor quiet rows and restrained surfaces over dashboard card grids.
- Avoid gamification, streaks, vanity metrics, decorative animation, excessive
  gradients, emoji-heavy UI, and toast notifications.
- Empty states should be brief text, not illustrations or onboarding panels.
- Editor templates change formatting only, never document structure.
- Portal fixed overlays triggered inside `.chrome` to `document.body`.

## Scope

Uploads, direct messages, moderation, blocking, and full-text search are not
implemented. Do not imply otherwise.
