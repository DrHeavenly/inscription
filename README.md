# Inscription

A social writing platform with a focused text editor, long-form reading,
publishing, series, reactions, follows, and threaded comments.

## Local development

```bash
npm install
npm run seed
npm run dev
```

Open <http://localhost:3000>. Seeded handles use password `writeslowly`.
`npm run reset` replaces local data with the examples.

## Production

Vercel requires `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. Local development
uses the gitignored `data/inscription.db`.

## Code map

- `app/`: routes and Server Actions
- `components/`: shared interface
- `lib/`: database, auth, queries, Markdown, formatting
- `scripts/seed.ts`: example content

See `AGENTS.md` before making changes.
