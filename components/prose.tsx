import { parseBlocks } from "@/lib/markdown";

/** Renders the Markdown subset. Everything was escaped during parsing. */
export function Prose({ source }: { source: string }) {
  const blocks = parseBlocks(source);
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.type) {
          // A heading inside a piece is chapter furniture rather than display
          // type, and how large it is set is the reading surface's decision.
          // The sizes used to be written here, where no rule in the stylesheet
          // could reach them.
          case "h": {
            const Tag = (["h1", "h2", "h3"] as const)[b.level - 1];
            return <Tag key={i} dangerouslySetInnerHTML={{ __html: b.html }} />;
          }
          case "quote":
            return <blockquote key={i} dangerouslySetInnerHTML={{ __html: b.html }} />;
          case "ul":
            return (
              <ul key={i}>
                {b.items.map((it, j) => (
                  <li key={j} dangerouslySetInnerHTML={{ __html: it }} />
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={i}>
                {b.items.map((it, j) => (
                  <li key={j} dangerouslySetInnerHTML={{ __html: it }} />
                ))}
              </ol>
            );
          // The scene break. It stays a plain rule in the markup and is drawn as
          // the reading surface's ornament, so it takes the theme with everything
          // else and a piece read outside that surface still separates cleanly.
          case "hr":
            return <hr key={i} />;
          default:
            return <p key={i} dangerouslySetInnerHTML={{ __html: b.html }} />;
        }
      })}
    </>
  );
}
