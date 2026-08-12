import Link from "next/link";
import { redirect } from "next/navigation";
import { Brand } from "@/components/brand";
import { currentUser } from "@/lib/auth";
import { CreateListForm } from "../[id]/list-controls";

/**
 * Where a reading list starts.
 *
 * A static segment beside `[id]`, which Next resolves first, so `/list/new` is
 * this page and every other `/list/…` is a list. Ids are sixteen hex characters
 * (`uid()`), so no list can ever be shadowed by this route.
 */
export default async function NewListPage() {
  const me = await currentUser();
  if (!me) redirect("/login");

  return (
    <main className="library-page">
      <header className="search-header">
        <Brand back />
        <nav className="page-links" aria-label="Primary">
          <Link href="/library">Library</Link>
          <Link href={`/u/${me.handle}`}>Profile</Link>
        </nav>
      </header>

      <div className="library-content" id="main">
        <span className="eyebrow">Reading list</span>
        <h1 className="serif">A shelf of your own.</h1>
        <p>
          A list gathers pieces by anyone. Keep it to yourself, share the link, or put it on your
          profile — you can change your mind later.
        </p>
        <CreateListForm />
      </div>
    </main>
  );
}
