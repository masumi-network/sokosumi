import { describe, expect, it } from "vitest";
import { renderCmoSignupRecoveryEmail } from "../index.js";
import en from "../locales/en.json" with { type: "json" };

const BUTTON_URL =
  "https://app.cmo.example/?hire=1&utm_source=email&utm_campaign=cmo-recovery&utm_content=a-1";
const UNSUBSCRIBE_URL = "https://app.cmo.example/unsubscribe?token=t-1";

describe("renderCmoSignupRecoveryEmail", () => {
  it("sends the 1st fixed text with the button to the hire form", async () => {
    const rendered = await renderCmoSignupRecoveryEmail({
      number: 1,
      buttonUrl: BUTTON_URL,
      unsubscribeUrl: UNSUBSCRIBE_URL,
      locale: "en",
    });

    expect(rendered.subject).toBe("Tell me your website and I'll get to work");
    expect(rendered.text).toContain(
      "You signed up for CMO.XYZ but haven't given me your website yet.",
    );
    expect(rendered.text).toContain("Give Cuso your website");
    expect(rendered.text).toContain("Turn these reminders off");
  });

  it("sends the 2nd fixed text", async () => {
    const rendered = await renderCmoSignupRecoveryEmail({
      number: 2,
      buttonUrl: BUTTON_URL,
      unsubscribeUrl: UNSUBSCRIBE_URL,
      locale: "en",
    });

    expect(rendered.subject).toBe("Still want a marketing strategy?");
    expect(rendered.text).toContain("One address is all I need to start.");
    expect(rendered.text).toContain("Start with your website");
  });

  it.each([1, 2] as const)(
    "links only to the hire form, the unsubscribe page and cmo.xyz, in every locale (email %s)",
    async (number) => {
      for (const locale of ["en", "de", "es"]) {
        const rendered = await renderCmoSignupRecoveryEmail({
          number,
          buttonUrl: BUTTON_URL,
          unsubscribeUrl: UNSUBSCRIBE_URL,
          locale,
        });
        const links = [
          ...rendered.html.matchAll(/<a [^>]*href="([^"]+)"/g),
        ].map((match) => match[1]?.replaceAll("&amp;", "&"));
        expect(links).toEqual([BUTTON_URL, UNSUBSCRIBE_URL, "https://cmo.xyz"]);
        expect(rendered.html).not.toMatch(/sokosumi/i);
        expect(`${rendered.subject}\n${rendered.text}`).not.toMatch(/—/);
      }
    },
  );

  it("keeps the 1st email under 150 words", () => {
    const { subject, body } = en.cmoSignupRecovery.first;
    expect(`${subject} ${body}`.split(/\s+/).length).toBeLessThan(150);
  });
});
