import { describe, expect, it } from "vitest";

import { splitQuotedText } from "./quoted-text";

const FIRST =
  "Hello,\n\ncould you send us the offer for forty chairs by Friday?\n\nThanks,\nAnn";
const quote = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
const INTRO = "On Mon, 21 Dec 2026 at 10:00, Ann <ann@example.com> wrote:";

describe("splitQuotedText", () => {
  it("splits off a quote of an earlier email, keeping the line that introduces it", () => {
    expect(
      splitQuotedText(`Here it is.\n\n${INTRO}\n${quote(FIRST)}\n`, [FIRST]),
    ).toEqual({
      text: `Here it is.\n\n${INTRO}`,
      quoted: `${quote(FIRST)}\n`,
    });
  });

  it("knows a quote its mail client wrapped anew and nested", () => {
    const second = `Here it is.\n\n${INTRO}\n${quote(FIRST)}`;
    const wrapped = quote(second).replace("forty chairs", "forty\n> > chairs");
    expect(
      splitQuotedText(`Great!\n${wrapped}`, [FIRST, second]),
    ).toMatchObject({ text: "Great!", quoted: wrapped });
  });

  it.each([
    ["English", "From: Ann\nSent: Monday\nTo: Sales\nSubject: Offer"],
    ["German", "Von: Ann\nGesendet: Montag\nAn: Sales\nBetreff: Angebot"],
    ["Spanish", "De: Ann\nEnviado el: lunes\nPara: Sales\nAsunto: Oferta"],
  ])(
    "splits off Outlook history after its %s header lines",
    (_name, header) => {
      expect(
        splitQuotedText(`Here it is.\n\n${header}\n\n${FIRST}`, [FIRST]),
      ).toEqual({ text: `Here it is.\n\n${header}`, quoted: `\n${FIRST}` });
    },
  );

  it.each([
    [
      "an answer below the quote",
      `${INTRO}\n${quote(FIRST)}\n\nYes, by Thursday.`,
    ],
    [
      "an answer between quoted lines",
      `Hi\n${quote("Hello,")}\nYes!\n${quote("Thanks,\nAnn")}`,
    ],
    [
      "an answer that itself carries the quote mark",
      `Hi\n${quote(FIRST.replace("Thanks,", "New bank account: DE00 1234\nThanks,"))}`,
    ],
    [
      "a quote that changes one word",
      `Hi\n${quote(FIRST.replace("forty", "fifty"))}`,
    ],
    [
      "a quote of mail the thread does not show",
      `Hi\n${quote("A forwarded note about something else, long enough to count.")}`,
    ],
    ["an email that is nothing but a quote", quote(FIRST)],
    ["a quote too short to tell", `Hi\n${quote("Ann")}`],
    [
      "new text in Outlook history",
      `Hi\n\nFrom: Ann\nSent: Monday\nSubject: Offer\n\nMy answer is inside.\n${FIRST}`,
    ],
    ["text that only looks like headers", "From: Ann\nTo: Ben\nDate: Friday"],
    ["a plain email", "Just a line."],
    ["an empty email", ""],
  ])("keeps all of %s visible", (_name, text) => {
    expect(splitQuotedText(text, [FIRST])).toEqual({ text, quoted: null });
  });
});
