import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { all, one, run, uid, now } from "@/lib/db";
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

  const docs = await all<DocRecord>(
    `SELECT id, parent_id, title, body, position, is_note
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

  return (
    <Composer
      handle={me.handle}
      projectId={active.id}
      projectTitle={projectRow?.title ?? active.title}
      projects={projects}
      docs={docs}
      series={series.map((s) => ({ id: s.id, title: s.title, next: s.n + 1 }))}
    />
  );
}
