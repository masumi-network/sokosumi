import { describe, expect, it } from "vitest";
import { renderCmoWelcomeEmail } from "../index.js";

const APPROVED_TEXT = `Hi,

I'm Patrick, founder of CMO.XYZ. Thanks for signing up.

You're one of our first users. If anything feels off or you have an idea, reply to this email. It comes straight to me.

Or book a quick chat: https://cal.com/patricktobler

Patrick
Sumico, Inc.`;

describe("renderCmoWelcomeEmail", () => {
  it("sends Patrick's approved welcome as plain text", async () => {
    const rendered = await renderCmoWelcomeEmail({ locale: "en" });

    expect(rendered.subject).toBe("Welcome to CMO.XYZ");
    expect(rendered.text).toBe(APPROVED_TEXT);
  });

  it("is a plain email: no CMO template, one link, his photo as a JPG", async () => {
    const rendered = await renderCmoWelcomeEmail({ locale: "en" });

    const links = [...rendered.html.matchAll(/<a [^>]*href="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(links).toEqual(["https://cal.com/patricktobler"]);
    const images = [...rendered.html.matchAll(/<img [^>]*src="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(images).toEqual(["https://www.cmo.xyz/assets/patrick-tobler.jpg"]);
    expect(rendered.html).toContain("Sumico, Inc.");
  });

  it.each(["en", "de", "es"])(
    "never names Sokosumi or uses an em dash (%s)",
    async (locale) => {
      const rendered = await renderCmoWelcomeEmail({ locale });

      expect(rendered.html).not.toMatch(/sokosumi/i);
      expect(`${rendered.subject}\n${rendered.text}`).not.toMatch(/—/);
      expect(rendered.text).toContain("https://cal.com/patricktobler");
    },
  );
});
