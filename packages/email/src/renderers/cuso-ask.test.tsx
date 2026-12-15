import { describe, expect, it } from "vitest";

import { type CusoAskEmailProps, renderCusoAskEmail } from "../index.js";

const APP_URL = "https://app.cmo.example/strategy?project=p-1";

/** Sokosumi's name or any address on its domains. */
const NAMES_SOKOSUMI = /sokosumi/i;

const EVERY_ASK: CusoAskEmailProps[] = [
  { kind: "strategy", appUrl: APP_URL, business: "Harbor Bikes" },
  { kind: "drafts", appUrl: APP_URL, business: "Harbor Bikes", count: 1 },
  { kind: "drafts", appUrl: APP_URL, business: "Harbor Bikes", count: 3 },
];

describe("renderCusoAskEmail", () => {
  it("asks for the strategy's approval, naming the business", async () => {
    const rendered = await renderCusoAskEmail({
      kind: "strategy",
      appUrl: APP_URL,
      business: "Harbor Bikes",
      locale: "en",
    });

    expect(rendered.subject).toBe("Your strategy for Harbor Bikes is ready");
    expect(rendered.text).toContain("Approve it and I make the month.");
    expect(rendered.text).toContain("Review strategy");
    expect(rendered.text).toContain("Reply to this email");
  });

  it("counts the posts that wait, one or many", async () => {
    const one = await renderCusoAskEmail({
      kind: "drafts",
      appUrl: APP_URL,
      business: "Harbor Bikes",
      count: 1,
    });
    const three = await renderCusoAskEmail({
      kind: "drafts",
      appUrl: APP_URL,
      business: "Harbor Bikes",
      count: 3,
    });

    expect(one.subject).toBe("1 post for Harbor Bikes waits for your OK");
    expect(three.subject).toBe("3 posts for Harbor Bikes wait for your OK");
    expect(three.text).toContain("Nothing goes out until you approve.");
  });

  it("links only to the app and cmo.xyz, and names nothing of Sokosumi", async () => {
    for (const ask of EVERY_ASK) {
      for (const locale of ["en", "de", "es"]) {
        const rendered = await renderCusoAskEmail({ ...ask, locale });
        const links = [
          ...rendered.html.matchAll(/<a [^>]*href="([^"]+)"/g),
        ].map((match) => match[1]?.replaceAll("&amp;", "&"));
        expect(links).toEqual([APP_URL, "https://cmo.xyz"]);
        expect(rendered.subject).not.toMatch(NAMES_SOKOSUMI);
        expect(rendered.html).not.toMatch(NAMES_SOKOSUMI);
        expect(rendered.text).not.toMatch(NAMES_SOKOSUMI);
        expect(rendered.text).toContain("Sumico, Inc.");
      }
    }
  });

  it("shows a business name as text, never as markup", async () => {
    const rendered = await renderCusoAskEmail({
      kind: "strategy",
      appUrl: APP_URL,
      business: '<img src="https://evil.example/x.png"> Shop',
    });

    expect(rendered.html).not.toContain('<img src="https://evil.example');
  });
});
