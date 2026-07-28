import { parseBlocks } from "@/lib/markdown";

/** Renders the Markdown subset. Everything was escaped during parsing. */
export function Prose({ source }: { source: string }) {
  const blocks = parseBlocks(source);
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.type) {
          case "h": {
            const Tag = (["h1", "h2", "h3"] as const)[b.level - 1];
            const size = [30, 24, 19][b.level - 1];
            return (
              <Tag
                key={i}
                style={{ fontSize: size, lineHeight: 1.3, marginTop: b.level === 1 ? 0 : "0.3em" }}
                dangerouslySetInnerHTML={{ __html: b.html }}
              />
            );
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
          case "hr":
            return <hr key={i} />;
          default:
            return <p key={i} dangerouslySetInnerHTML={{ __html: b.html }} />;
        }
      })}
    </>
  );
}
