import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { all, one, run, uid, now } from "@/lib/db";
import { postScope } from "@/lib/visibility";
import { Composer, type DocRecord } from "@/components/composer";

export default async function WritePage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string }>;
}) {
  const me = await currentUser();
  if (!me) redirect("/login");

  const { project: wanted } = await searchParams;

  let projects = await all<{ id: string; title: string }>(
    "SELECT id, title FROM projects WHERE owner_id = ? ORDER BY created_at ASC",
    me.id,
  );

  // A writer always has somewhere to work, even on a fresh account.
  if (projects.length === 0) {
    const id = uid();
    await run("INSERT INTO projects (id, owner_id, title, created_at) VALUES (?, ?, ?, ?)",
      id, me.id, "Untitled project", now());
    await run(
      `INSERT INTO docs (id, project_id, parent_id, title, body, position, is_note, created_at, updated_at)
       VALUES (?, ?, NULL, ?, '', 0, 0, ?, ?)`,
      uid(), id, "Untitled", now(), now(),
    );
    projects = [{ id, title: "Untitled project" }];
  }

  const active = projects.find((p) => p.id === wanted) ?? projects[0];

  // `version` and `updated_at` come down with the text because §4.2's two
  // safety mechanisms need them at mount: the version is the `baseVersion` every
  // save rides on, and `updated_at` is what the localStorage mirror's timestamp
  // is compared against to decide whether there is anything to recover.
  const docs = await all<DocRecord>(
    `SELECT id, parent_id, title, body, position, is_note, version, updated_at
       FROM docs WHERE project_id = ?
      ORDER BY is_note ASC, position ASC, created_at ASC`,
    active.id,
  );

  const series = await all<{ id: string; title: string; n: number }>(
    `SELECT s.id, s.title,
            (SELECT COUNT(*) FROM posts p WHERE p.series_id = s.id) AS n
       FROM series s WHERE s.author_id = ? ORDER BY s.created_at DESC`,
    me.id,
  );

  const projectRow = await one<{ title: string }>("SELECT title FROM projects WHERE id = ?", active.id);

  // §4.3's tag autocomplete, against the vocabulary that already exists. It
  // composes `postScope` like every other query that reads `posts`: a tag is
  // only public knowledge because the piece carrying it is, and a draft's tags
  // are the author's business. Ordered by use, because the tag a writer is
  // reaching for is almost always one other people have reached for.
  // Mutes are off here on purpose: a muted tag is one this writer does not want
  // to read, and hiding its *name* is how they end up spelling it a second way
  // — which is the fragmentation the autocomplete exists to prevent.
  const scope = postScope(me.id, { listing: "public", mutes: false });
  const vocabulary = await all<{ tag: string }>(
    `SELECT t.tag FROM post_tags t JOIN posts p ON p.id = t.post_id
      WHERE ${scope.sql}
      GROUP BY t.tag ORDER BY COUNT(*) DESC, t.tag ASC LIMIT 200`,
    ...scope.params,
  );

  return (
    <Composer
      handle={me.handle}
      projectId={active.id}
      projectTitle={projectRow?.title ?? active.title}
      projects={projects}
      docs={docs}
      series={series.map((s) => ({ id: s.id, title: s.title, next: s.n + 1 }))}
      tags={vocabulary.map((t) => t.tag)}
    />
  );
}
