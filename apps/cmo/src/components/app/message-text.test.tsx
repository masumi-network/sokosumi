import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MessageText, messageBlocks } from "./message-text";

const TABLE = [
  "Here are the three:",
  "",
  "| Name | Website | One strength |",
  "|---|---|---|",
  "| Crossmint | https://www.crossmint.com/ | **APIs** and no-code tools |",
  "| Venly | https://www.venly.io/ |",
  "",
  "These are from your Brand Brain.",
].join("\n");

const plain = (text: string) => [text];

describe("messageBlocks", () => {
  it("splits a message into its words and its table", () => {
    expect(messageBlocks(TABLE)).toEqual([
      { kind: "text", text: "Here are the three:" },
      {
        kind: "table",
        head: ["Name", "Website", "One strength"],
        rows: [
          [
            "Crossmint",
            "https://www.crossmint.com/",
            "**APIs** and no-code tools",
          ],
          ["Venly", "https://www.venly.io/"],
        ],
      },
      { kind: "text", text: "These are from your Brand Brain." },
    ]);
  });

  it("keeps a list Cuso wrote as its items", () => {
    expect(
      messageBlocks(
        "Three events:\n\n- Tue: Hackerspace\n- Wed: AWS Dublin\n* Fri: Give(a)Go\n\nI'd pick Give(a)Go.",
      ),
    ).toEqual([
      { kind: "text", text: "Three events:" },
      {
        kind: "list",
        ordered: false,
        start: 1,
        items: ["Tue: Hackerspace", "Wed: AWS Dublin", "Fri: Give(a)Go"],
      },
      { kind: "text", text: "I'd pick Give(a)Go." },
    ]);
  });

  it("keeps a numbered list in its order", () => {
    expect(messageBlocks("1. Connect X\n2. Approve the strategy")).toEqual([
      {
        kind: "list",
        ordered: true,
        start: 1,
        items: ["Connect X", "Approve the strategy"],
      },
    ]);
  });

  it("keeps a numbered list whole across blank lines and indented detail", () => {
    expect(
      messageBlocks(
        "3. **Connect X**\n   It takes a minute.\n\n4. **Approve**\n\nThat's all.",
      ),
    ).toEqual([
      {
        kind: "list",
        ordered: true,
        start: 3,
        items: ["**Connect X** It takes a minute.", "**Approve**"],
      },
      { kind: "text", text: "That's all." },
    ]);
  });

  it("leaves a line that starts with a year as words", () => {
    const text = "2026. was the year we shipped.";
    expect(messageBlocks(text)).toEqual([{ kind: "text", text }]);
  });

  it("leaves pipes that are not a table as written", () => {
    const text = "Use a | b here.\n| not a table |\nDone.";
    expect(messageBlocks(text)).toEqual([{ kind: "text", text }]);
  });
});

describe("MessageText", () => {
  it("shows a table Cuso wrote as a table, not as pipes and dashes", () => {
    const html = renderToStaticMarkup(
      <MessageText content={TABLE} inline={plain} />,
    );
    expect(html).toContain('<th scope="col">Website</th>');
    expect(html).toContain("<td>Crossmint</td>");
    expect(html).not.toContain("|---|");
    expect(html).not.toContain("| Name |");
    // A short row still fills its columns.
    expect(html).toContain("<td>https://www.venly.io/</td><td></td>");
    expect(html).toContain('<p class="txt">Here are the three:</p>');
  });

  it("keeps a message without a table as one paragraph", () => {
    expect(
      renderToStaticMarkup(
        <MessageText content={"One.\n\nTwo."} inline={plain} />,
      ),
    ).toBe('<p class="txt">One.\n\nTwo.</p>');
  });

  it("keeps a numbered list's own numbers", () => {
    expect(
      renderToStaticMarkup(
        <MessageText content={"3. Connect X\n4. Approve"} inline={plain} />,
      ),
    ).toBe(
      '<ol class="txt txt-list" start="3"><li>Connect X</li><li>Approve</li></ol>',
    );
  });

  it("shows a list as a list, not as lines of dashes", () => {
    expect(
      renderToStaticMarkup(
        <MessageText
          content={"Next:\n- Connect X\n- Approve"}
          inline={plain}
        />,
      ),
    ).toBe(
      '<p class="txt">Next:</p><ul class="txt txt-list"><li>Connect X</li><li>Approve</li></ul>',
    );
  });
});
