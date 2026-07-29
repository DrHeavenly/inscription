# Inscription

A social writing platform — publish blogs, fiction, short stories, essays, and
serialized work to a shared forum, and be read closely.

Half writing tool, half community. The text editor is a real writing environment
with a document tree, page formats, and typographic control; the reading side
gives the reader the same control the writer had.

## Running it

```bash
npm install
npm run seed     # demo writers, pieces, comments, and one working project
npm run dev
```

Then open http://localhost:3000.

## Deploying to Vercel

Inscription uses a local SQLite file during development and a Turso/libSQL
database in production. Before deploying, add `TURSO_DATABASE_URL` and
`TURSO_AUTH_TOKEN` to the Vercel project for Production, Preview, and
Development. The app intentionally refuses to use an ephemeral database on
Vercel, since doing so would appear to work while silently losing writing.

Seeded accounts — `mirevale`, `j.oyelaran`, `tovey`, `anneke.ff`, `p.harrow` —
all use the password `writeslowly`. `npm run reset` wipes and reseeds.

## Stack

Next.js App Router, React 19, TypeScript, and SQLite via libSQL. Locally the
database is just a file in `data/` (gitignored) — no services and no API keys to
run it. In production the same client points at Turso, because a serverless
filesystem is ephemeral and would lose every write.

Mutations are Server Actions (`app/actions.ts`) — there is no REST layer. Auth is
`scrypt` plus an httpOnly session cookie.

## Layout

```
app/            routes — feed (/), story, comments, text editor, profile, login
  actions.ts    every mutation in the app
  globals.css   the five themes and the component classes
  prefs.tsx     client-side reading/format preferences
components/     shared UI
lib/            db, auth, queries, markdown, formatting
scripts/seed.ts demo content
```

`claude.md` holds the working rules and the full design parameters.
`spec.md` describes the screens, data model, and what is deliberately unbuilt.
