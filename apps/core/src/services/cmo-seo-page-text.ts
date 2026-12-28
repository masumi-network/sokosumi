import { Parser } from "htmlparser2";

const UNSEEN_TAGS = new Set(["script", "style", "noscript", "template"]);
export const flat = (text: string) =>
  text.replace(/\s+/g, " ").trim().toLowerCase();

/** What a visitor and Google read on the page: its text, plus its meta descriptions. */
export function pageText(html: string, bodyOnly = false): string {
  const parts: string[] = [];
  const hidden = bodyOnly
    ? new Set([...UNSEEN_TAGS, "head", "title", "nav", "footer", "aside"])
    : UNSEEN_TAGS;
  let unseen = 0;
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (
          unseen ||
          hidden.has(name) ||
          (bodyOnly &&
            ("hidden" in attributes ||
              attributes["aria-hidden"] === "true" ||
              /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(
                attributes.style ?? "",
              )))
        )
          unseen += 1;
        parts.push(" ");
        if (!bodyOnly && name === "meta" && attributes.content)
          parts.push(attributes.content, " ");
      },
      ontext(text) {
        if (unseen === 0) parts.push(text);
      },
      onclosetag() {
        parts.push(" ");
        if (unseen > 0) unseen -= 1;
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  // Text arrives in pieces around each entity: joined as is, with a space only at a tag.
  return flat(parts.join(""));
}
