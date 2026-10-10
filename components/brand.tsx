import Link from "next/link";

/** The wordmark: a rubricated initial beside the name. The initial is the one
 *  place the accent appears at rest, the way a manuscript's red capital marks
 *  where a text begins; everywhere else the accent waits for a pointer. */
export function Brand({ back = false }: { back?: boolean }) {
  return (
    <Link href="/" className="brand" aria-label={back ? "Back to Inscription" : "Inscription home"}>
      {back && <span className="brand-back" aria-hidden="true">←</span>}
      <span className="brand-mark" aria-hidden="true">I</span>
      <span className="brand-name">Inscription</span>
    </Link>
  );
}
