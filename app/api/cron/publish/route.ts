import { revalidatePath } from "next/cache";
import { cronAuthorized, cronJson } from "@/lib/cron-auth";
import { all, now, run } from "@/lib/db";
import { notify, notifyOnPublish } from "@/lib/notifications";
import { indexPost } from "@/lib/search";

/**
 * §2.2's scheduled publishing: the route that flips a piece the writer set a
 * time on.
 *
 * The second of the app's three route handlers, and for the same reason as the
 * first — a scheduler speaks HTTP and has no session to act under. Everything a
 * person does is still a Server Action.
 *
 * A post is due when it is a draft, carries a `publish_at`, and that time has
 * passed. The flip sets `visibility` and `published_at` together, because a
 * public row with a null `published_at` is invisible to every list in the app
 * (they all require both) and would be a piece that published into silence.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Due = {
  id: string;
  author_id: string;
  title: string;
  body: string;
  handle: string;
  series_id: string | null;
};

export async function GET(request: Request) {
  const gate = cronAuthorized(request);
  if (gate === "unconfigured") {
    return cronJson({ ok: false, error: "cron secret not configured" }, 503);
  }
  if (gate === "denied") return cronJson({ ok: false, error: "unauthorized" }, 401);

  const at = now();
  const started = performance.now();

  const due = await all<Due>(
    `SELECT p.id, p.author_id, p.title, p.body, p.series_id, u.handle
       FROM posts p
       JOIN users u ON u.id = p.author_id
      WHERE p.visibility = 'draft'
        AND p.publish_at IS NOT NULL
        AND p.publish_at <= ?
      ORDER BY p.publish_at ASC
      LIMIT 200`,
    at,
  );

  const published: string[] = [];
  for (const post of due) {
    // Guarded on the same three conditions the SELECT used, so two overlapping
    // runs cannot both publish one piece and notify twice. The row is the lock.
    const res = await run(
      `UPDATE posts
          SET visibility = 'public', published_at = ?, publish_at = NULL, updated_at = ?
        WHERE id = ? AND visibility = 'draft' AND publish_at IS NOT NULL AND publish_at <= ?`,
      at, at, post.id, at,
    );
    if (res.rowsAffected === 0) continue;

    await indexPost({ id: post.id, title: post.title, body: post.body });
    // Followers and series followers, through the same path an ordinary
    // publication takes — it is idempotent on the post id, so a piece flipped by
    // hand and then by the scheduler still announces itself once.
    await notifyOnPublish(post.id);
    // §2.4's "your scheduled post published". The one notification here whose
    // recipient is the author: they set a time and were not present when it
    // arrived, which is the whole reason this kind exists. `notify` refuses a
    // row whose actor is its recipient, so this carries no actor at all.
    await notify({ userId: post.author_id, kind: "scheduled", postId: post.id });
    revalidatePath(`/s/${post.id}`);
    revalidatePath(`/u/${post.handle}`);
    published.push(post.id);
  }

  if (published.length) revalidatePath("/");

  return cronJson({
    ok: true,
    at,
    ms: Math.round(performance.now() - started),
    due: due.length,
    published: published.length,
  });
}
