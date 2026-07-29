import Link from "next/link";

export function Brand({ back = false }: { back?: boolean }) {
  return (
    <Link href="/" className="brand" aria-label={back ? "Back to Inscription" : "Inscription home"}>
      {back && <span className="brand-back" aria-hidden="true">←</span>}
      <span className="brand-mark" aria-hidden="true"><span /></span>
      <span className="brand-name">Inscription</span>
    </Link>
  );
}
