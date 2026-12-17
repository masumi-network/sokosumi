import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import english from "../../../../messages/en.json";
import JobDetailsInputs from "./inputs";

const WIDTH = 160;
const TOKEN = "x".repeat(300);

/**
 * What this checks, in a real browser (happy-dom has no layout):
 * - an unbroken value (a long token in Markdown, compact JSON) stays inside
 *   a 160px column instead of growing past it;
 * - a sentence wraps between words: "Switzerland" stays on one line.
 */
it("keeps job input values inside a narrow column and wraps between words", async () => {
  await page.viewport(1280, 720);
  const input = JSON.stringify({
    question: "Which agencies in Switzerland are the strongest prospects?",
    token: TOKEN,
    payload: { [TOKEN]: TOKEN },
  });
  const inputSchema = JSON.stringify({
    input_data: [
      { id: "question", type: "text", name: "Question", data: {} },
      { id: "token", type: "text", name: "Token", data: {} },
      { id: "payload", type: "number", name: "Payload", data: {} },
    ],
  });
  render(
    <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
      <main style={{ width: WIDTH }}>
        <JobDetailsInputs input={input} inputSchema={inputSchema} />
      </main>
    </NextIntlClientProvider>,
  );
  const main = document.querySelector("main") as HTMLElement;
  const right = main.getBoundingClientRect().right;
  // Each input row is a label span, then the value box.
  const values = [...main.querySelectorAll(".space-y-4 > div > span + div")];
  const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  let textNode: Node | null = walker.nextNode();
  while (textNode && !textNode.textContent?.includes("Switzerland")) {
    textNode = walker.nextNode();
  }
  let switzerlandLines = 0;
  if (textNode?.textContent) {
    const start = textNode.textContent.indexOf("Switzerland");
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, start + "Switzerland".length);
    switzerlandLines = new Set(
      [...range.getClientRects()].map((rect) => Math.round(rect.top)),
    ).size;
  }
  expect(values.length).toBeGreaterThanOrEqual(3);
  for (const value of values) {
    expect(value.getBoundingClientRect().right).toBeLessThanOrEqual(right + 1);
    expect(value.scrollWidth).toBeLessThanOrEqual(WIDTH + 1);
  }
  expect(switzerlandLines).toBe(1);
});
