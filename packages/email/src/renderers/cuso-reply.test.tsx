import { describe, expect, it } from "vitest";

import { renderCusoReplyEmail } from "../index.js";

const APP_URL = "https://app.cmo.example/chat?project=p1";

/** Sokosumi's name or any address on its domains. */
const NAMES_SOKOSUMI = /sokosumi/i;

describe("renderCusoReplyEmail", () => {
  it("renders Cuso's Markdown answer as HTML and plain text under a reply subject", async () => {
    const rendered = await renderCusoReplyEmail({
      answer:
        "Here is the plan:\n\n- **Three** LinkedIn posts\n- One [guide](https://acme.example/guide)",
      appUrl: APP_URL,
      locale: "en",
      threadSubject: "Next week's posts",
    });

    expect(rendered.subject).toBe("Re: Next week's posts");
    expect(rendered.html).toContain("<strong");
    expect(rendered.html).toMatch(/<li[^>]*>.*Three/);
    expect(rendered.html).toContain('href="https://acme.example/guide"');
    expect(rendered.html).toContain(
      `href="${APP_URL.replaceAll("&", "&amp;")}"`,
    );
    expect(rendered.html).toContain("Open in CMO.XYZ");
    expect(rendered.html).toContain("Sumico, Inc.");
    expect(rendered.text).toContain("Three LinkedIn posts");
    expect(rendered.text).toContain("Sumico, Inc.");
    expect(rendered.text).not.toContain("**");
  });

  it("keeps an existing reply prefix and gives an empty subject a name", async () => {
    const replied = await renderCusoReplyEmail({
      answer: "Done.",
      appUrl: APP_URL,
      threadSubject: "RE: Pricing page",
    });
    const untitled = await renderCusoReplyEmail({
      answer: "Done.",
      appUrl: APP_URL,
      threadSubject: "  ",
    });

    expect(replied.subject).toBe("RE: Pricing page");
    expect(untitled.subject).toBe("Re: Your message to Cuso");
  });

  it("names and links nothing of Sokosumi in the subject, HTML or text", async () => {
    for (const reply of [
      { answer: "All set. Your **three** posts go out on Monday." },
      { failure: "failed" as const },
      { failure: "cancelled" as const },
      { failure: "usageLimit" as const },
    ]) {
      for (const locale of ["en", "de", "es"]) {
        const rendered = await renderCusoReplyEmail({
          ...reply,
          appUrl: APP_URL,
          locale,
          threadSubject: "Plan",
        });
        expect(rendered.subject).not.toMatch(NAMES_SOKOSUMI);
        expect(rendered.html).not.toMatch(NAMES_SOKOSUMI);
        expect(rendered.text).not.toMatch(NAMES_SOKOSUMI);
      }
    }
  });

  it("sends the words the CMO chat shows for a reply that did not finish", async () => {
    const words = {
      cancelled: "The reply stopped before it finished.",
      usageLimit:
        "Your assistant has reached its usage limit. It can respond again when the limit is raised or resets.",
      failed:
        "Something went wrong on our side. Try again. If it keeps happening, contact support.",
    } as const;
    for (const [failure, text] of Object.entries(words)) {
      const rendered = await renderCusoReplyEmail({
        appUrl: APP_URL,
        failure: failure as keyof typeof words,
        locale: "en",
        threadSubject: "Plan",
      });
      expect(rendered.text).toContain(text);
    }
  });

  it("shows raw HTML in an answer as text instead of rendering it", async () => {
    const rendered = await renderCusoReplyEmail({
      answer:
        'Quoted: <a href="https://evil.example">click</a> <img src="https://track.example/p.gif">\n\nUse `a < b` here.',
      appUrl: APP_URL,
      threadSubject: "Plan",
    });

    expect(rendered.html).not.toContain('href="https://evil.example"');
    expect(rendered.html).not.toContain('src="https://track.example/p.gif"');
    expect(rendered.text).toContain('<a href="https://evil.example">click</a>');
    expect(rendered.html).toContain("<code");
    expect(rendered.text).toContain("a < b");
  });

  it("keeps code in tilde fences as written", async () => {
    const rendered = await renderCusoReplyEmail({
      answer: 'Paste this:\n\n~~~\n<meta name="x">\n~~~',
      appUrl: APP_URL,
      threadSubject: "Plan",
    });

    expect(rendered.html).toContain("&lt;meta name=");
    expect(rendered.html).not.toContain("&amp;lt;");
  });
});
