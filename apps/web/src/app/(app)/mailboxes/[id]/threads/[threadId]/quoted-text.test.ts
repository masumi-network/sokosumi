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
const split = (text: string, earlier = [FIRST], subject = "Re: Offer") =>
  splitQuotedText(subject, text, earlier);

describe("splitQuotedText", () => {
  it("folds a quote of an earlier email without its marks, keeping the line that introduces it", () => {
    expect(split(`Here it is.\n\n${INTRO}\n${quote(FIRST)}\n`)).toEqual({
      text: `Here it is.\n\n${INTRO}`,
      quoted: FIRST,
      matched: true,
    });
  });

  it("knows a quote its mail client wrapped anew, and drops the marks of one inside another", () => {
    const second = `Here it is, as you\nasked.\n\n${INTRO}\n${quote(FIRST)}`;
    const wrapped = quote(second).replace("as you\n> asked", "as\n> you asked");
    const result = split(`Great!\n${wrapped}`, [FIRST, second]);
    expect(result).toMatchObject({ text: "Great!", matched: true });
    expect(result.quoted).not.toMatch(/^>/m);
  });

  it.each([
    ["English", "From: Ann\nSent: Monday\nTo: Sales\nSubject: Offer"],
    ["German", "Von: Ann\nGesendet: Montag\nAn: Sales\nBetreff: Angebot"],
    ["Spanish", "De: Ann\nEnviado el: lunes\nPara: Sales\nAsunto: Oferta"],
  ])("folds Outlook history after its %s header lines", (_name, header) => {
    expect(split(`Here it is.\n\n${header}\n\n${FIRST}`)).toEqual({
      text: `Here it is.\n\n${header}`,
      quoted: FIRST,
      matched: true,
    });
  });

  it.each([
    [
      "of mail the thread does not show",
      "A note sent before this thread began.",
    ],
    ["that changes one word", FIRST.replace("forty", "fifty")],
    ["that is only a part of an earlier email", "Thanks,\nAnn"],
  ])("folds a quote %s, as not matched", (_name, quoted) => {
    expect(split(`Hi\n${quote(quoted)}`)).toEqual({
      text: "Hi",
      quoted,
      matched: false,
    });
  });

  it("folds only the last block when answers stand between quoted lines", () => {
    expect(
      split(`Hi\n${quote("Hello,")}\nYes!\n${quote("Thanks,\nAnn")}`),
    ).toMatchObject({ text: "Hi\n> Hello,\nYes!", quoted: "Thanks,\nAnn" });
  });

  it.each([
    ["an answer below the quote", `${INTRO}\n${quote(FIRST)}\n\nYes.`],
    [
      "an answer below quoted header lines",
      `${quote("From: Ann\nSubject: Offer\nCan you?")}\nYes, by Thursday.`,
    ],
    ["an email that is nothing but a quote", quote(FIRST)],
    [
      "text that only looks like headers",
      "Booking\nDate: Friday\nTo: Ben\nCc: Ann\nSee you.",
    ],
    ["a plain email", "Just a line."],
    ["an empty email", ""],
    ["a lone mark at the end", "Type this:\n>"],
  ])("keeps all of %s visible", (_name, text) => {
    expect(split(text)).toEqual({ text, quoted: null, matched: false });
  });

  it.each([
    ["Gmail", "---------- Forwarded message ---------"],
    ["a German client", "-------- Weitergeleitete Nachricht --------"],
    ["a Spanish client", "---------- Mensaje reenviado ---------"],
    ["Apple Mail", "Begin forwarded message:"],
    ["a quoted forward", "> Begin forwarded message:"],
  ])("never folds what %s forwards", (_name, marker) => {
    const text = `See below.\n\n${marker}\n${quote(FIRST)}`;
    expect(split(text)).toMatchObject({ text, quoted: null });
  });

  it.each(["Fwd: Offer", "FW: Offer", "WG: Angebot", "RV: Oferta"])(
    "never folds an email with the subject %s",
    (subject) => {
      const text = `FYI\n\nFrom: Ann\nSent: Monday\nSubject: Offer\n\n${FIRST}`;
      expect(split(text, [FIRST], subject)).toMatchObject({
        text,
        quoted: null,
      });
    },
  );
});

describe("quoted header lines", () => {
  it("keeps an answer written below them visible", () => {
    const text = "See below.\n> From: Ann\n> Subject: Offer\nYes, agreed.";

    expect(splitQuotedText("Re: Offer", text, []).quoted).toBeNull();
  });
});
