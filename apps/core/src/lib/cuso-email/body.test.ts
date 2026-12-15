import { describe, expect, it } from "vitest";

import { CUSO_EMAIL_BODY_MAX_CHARS, newEmailText } from "./body";

describe("the new text of a reply", () => {
  it("keeps a plain message as written, trimmed", () => {
    expect(newEmailText("\r\nPlan next week's posts.\r\nThanks!\r\n\r\n")).toBe(
      "Plan next week's posts.\nThanks!",
    );
  });

  it("drops the quoted history under Gmail's and Outlook's attribution lines", () => {
    expect(
      newEmailText(
        [
          "Yes, go with the second one.",
          "",
          "On Wed, Dec 9, 2026 at 10:00 AM Cuso <cuso@sokosumi.com> wrote:",
          "> Which draft do you prefer?",
        ].join("\n"),
      ),
    ).toBe("Yes, go with the second one.");
    expect(
      newEmailText(
        [
          "Sounds good.",
          "",
          "-----Original Message-----",
          "From: Cuso <cuso@sokosumi.com>",
          "Which draft?",
        ].join("\n"),
      ),
    ).toBe("Sounds good.");
    expect(
      newEmailText(
        [
          "Sounds good.",
          "________________________________",
          "From: Cuso <cuso@sokosumi.com>",
          "Sent: Wednesday, December 9, 2026 10:00",
        ].join("\n"),
      ),
    ).toBe("Sounds good.");
    expect(
      newEmailText(
        [
          "Sounds good.",
          "From: Cuso <cuso@sokosumi.com>",
          "Sent: Wednesday, December 9, 2026 10:00",
        ].join("\n"),
      ),
    ).toBe("Sounds good.");
    expect(
      newEmailText(
        "Passt.\n\nAm Mi., 9. Dez. 2026 um 10:00 Uhr schrieb Cuso <cuso@sokosumi.com>:\n> Welcher?",
      ),
    ).toBe("Passt.");
  });

  it("drops a wrapped attribution line and quoted lines inline", () => {
    expect(
      newEmailText(
        [
          "> Which one?",
          "The second.",
          "",
          "On Wed, Dec 9, 2026 at 10:00 AM Cuso",
          "<cuso@sokosumi.com> wrote:",
          "> older",
        ].join("\n"),
      ),
    ).toBe("The second.");
  });

  it("keeps a line that only starts with From:", () => {
    expect(newEmailText("From: our new launch page\nWhat do you think?")).toBe(
      "From: our new launch page\nWhat do you think?",
    );
  });

  it("drops the signature after the standard delimiter", () => {
    expect(newEmailText("Ship it.\n\n-- \nAda Lovelace\nAcme")).toBe(
      "Ship it.",
    );
  });

  it("reads mail that has only an HTML part, without its quote", () => {
    expect(
      newEmailText(
        "",
        '<div dir="ltr">Yes, the second one.</div><br><div class="gmail_quote"><div>On Wed, Dec 9, 2026 Cuso wrote:</div><blockquote>Which one?</blockquote></div>',
      ),
    ).toBe("Yes, the second one.");
  });

  it("caps the length", () => {
    expect(
      newEmailText("a".repeat(CUSO_EMAIL_BODY_MAX_CHARS + 50)),
    ).toHaveLength(CUSO_EMAIL_BODY_MAX_CHARS);
  });
});
