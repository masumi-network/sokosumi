import { describe, expect, it } from "vitest";

import {
  type CusoFixedReplyEmailProps,
  renderCusoFixedReplyEmail,
} from "../index.js";

const APP_URL = "https://app.cmo.example/";

/** Sokosumi's name or any address on its domains. */
const NAMES_SOKOSUMI = /sokosumi/i;

const EVERY_REPLY: CusoFixedReplyEmailProps[] = [
  { kind: "unknownSender", appUrl: APP_URL },
  { kind: "unverifiedMail", appUrl: APP_URL },
  { kind: "noCuso", appUrl: APP_URL },
  { kind: "inviteOnly", appUrl: APP_URL },
  {
    kind: "chooseBusiness",
    appUrl: APP_URL,
    businesses: ["Harbor Bikes (harborbikes.com)", "Acme (acme.com)"],
  },
];

describe("renderCusoFixedReplyEmail", () => {
  it("asks which business with a numbered list", async () => {
    const rendered = await renderCusoFixedReplyEmail({
      kind: "chooseBusiness",
      appUrl: APP_URL,
      locale: "en",
      businesses: ["Harbor Bikes (harborbikes.com)", "Acme (acme.com)"],
    });
    expect(rendered.text).toContain("Which business is this about?");
    expect(rendered.text).toContain("1. Harbor Bikes (harborbikes.com)");
    expect(rendered.text).toContain("2. Acme (acme.com)");
    expect(rendered.text).toContain("Reply with its number or its name");
  });

  it("says what to do next for each refusal, linking only to the app and cmo.xyz", async () => {
    const unknown = await renderCusoFixedReplyEmail({
      kind: "unknownSender",
      appUrl: APP_URL,
    });
    const unverified = await renderCusoFixedReplyEmail({
      kind: "unverifiedMail",
      appUrl: APP_URL,
    });
    const noCuso = await renderCusoFixedReplyEmail({
      kind: "noCuso",
      appUrl: APP_URL,
    });
    const inviteOnly = await renderCusoFixedReplyEmail({
      kind: "inviteOnly",
      appUrl: APP_URL,
    });

    expect(unknown.text).toContain("Sign in to CMO.XYZ with this address");
    expect(unverified.text).toContain("couldn't verify");
    expect(noCuso.text).toContain("Hire Cuso");
    expect(inviteOnly.text).toContain("invite-only");
    for (const rendered of [unknown, unverified, noCuso, inviteOnly]) {
      const links = [...rendered.html.matchAll(/<a [^>]*href="([^"]+)"/g)].map(
        (match) => match[1],
      );
      expect(links).toEqual([APP_URL, "https://cmo.xyz"]);
      expect(rendered.text).toContain("Sumico, Inc.");
    }
  });

  it("names nothing of Sokosumi in any reply or language", async () => {
    for (const reply of EVERY_REPLY) {
      for (const locale of ["en", "de", "es"]) {
        const rendered = await renderCusoFixedReplyEmail({ ...reply, locale });
        expect(rendered.html).not.toMatch(NAMES_SOKOSUMI);
        expect(rendered.text).not.toMatch(NAMES_SOKOSUMI);
        expect(rendered.html).toContain("CMO.XYZ");
      }
    }
  });

  it("shows a business name as text, never as markup", async () => {
    const rendered = await renderCusoFixedReplyEmail({
      kind: "chooseBusiness",
      appUrl: APP_URL,
      businesses: ['<img src="https://evil.example/x.png"> Shop'],
    });

    expect(rendered.html).not.toContain('<img src="https://evil.example');
    expect(rendered.text).toContain("Shop");
  });
});
