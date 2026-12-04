import { describe, expect, it } from "vitest";

import { renderNewsletterEmail } from "./renderers/newsletter.js";
import {
  escapeHtmlText,
  extractTemplateVariables,
  interpolateNewsletterBlocks,
  interpolateTemplateText,
  isSafeTemplateUrl,
  resolveTemplateVariable,
} from "./template-interpolation.js";

describe("template-interpolation", () => {
  it("resolves flat and dotted paths while blocking prototype pollution", () => {
    const vars = {
      firstName: "Ada",
      position: 42,
      vip: true,
      user: { handle: "@ada" },
      nestedObj: { a: 1 },
    };
    expect(resolveTemplateVariable(vars, "firstName")).toBe("Ada");
    expect(resolveTemplateVariable(vars, "position")).toBe("42");
    expect(resolveTemplateVariable(vars, "vip")).toBe("true");
    expect(resolveTemplateVariable(vars, "user.handle")).toBe("@ada");
    expect(resolveTemplateVariable(vars, "missing")).toBe("");
    expect(resolveTemplateVariable(vars, "nestedObj")).toBe("");
    expect(resolveTemplateVariable(vars, "__proto__.polluted")).toBe("");
    expect(resolveTemplateVariable(vars, "constructor.name")).toBe("");
    expect(resolveTemplateVariable(vars, "toString")).toBe("");
  });

  it("interpolates text with optional HTML escaping and single-line normalization", () => {
    expect(
      interpolateTemplateText("Hello {{ firstName }}, you are #{{position}}!", {
        firstName: "Ada",
        position: 7,
      }),
    ).toBe("Hello Ada, you are #7!");

    expect(
      interpolateTemplateText(
        "<p>Hi {{name}}</p>",
        { name: `<script>alert("x")</script>` },
        { escapeHtml: true },
      ),
    ).toBe("<p>Hi &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p>");

    expect(
      interpolateTemplateText(
        "VIP invite for {{name}}",
        { name: "Ada\r\nBcc: attacker@evil.com" },
        { singleLine: true },
      ),
    ).toBe("VIP invite for Ada Bcc: attacker@evil.com");

    expect(escapeHtmlText(`a & b < c > d "e" 'f'`)).toBe(
      "a &amp; b &lt; c &gt; d &quot;e&quot; &#39;f&#39;",
    );
  });

  it("validates https:// and mailto: URLs safely", () => {
    expect(isSafeTemplateUrl("https://www.cmo.xyz/invite/?token=vip_1")).toBe(
      "https://www.cmo.xyz/invite/?token=vip_1",
    );
    expect(
      isSafeTemplateUrl("mailto:hello@cmo.xyz", { allowMailto: true }),
    ).toBe("mailto:hello@cmo.xyz");
    expect(
      isSafeTemplateUrl("mailto:hello@cmo.xyz", { allowMailto: false }),
    ).toBeUndefined();
    expect(
      isSafeTemplateUrl("javascript:alert(1)", { allowMailto: true }),
    ).toBeUndefined();
    expect(
      isSafeTemplateUrl("data:text/html,<script>alert(1)</script>", {
        allowMailto: true,
      }),
    ).toBeUndefined();
    expect(
      isSafeTemplateUrl("http://insecure.example.com", { allowMailto: true }),
    ).toBeUndefined();
  });

  it("interpolates newsletter blocks safely and renders HTML without script injection", async () => {
    const blocks = interpolateNewsletterBlocks(
      [
        { type: "heading", level: 1, text: "Welcome {{firstName}}" },
        {
          type: "text",
          text: "Spot #{{position}} — invited by {{inviterName}}.",
        },
        {
          type: "button",
          label: "Claim VIP for {{firstName}}",
          url: "{{vipInviteUrl}}",
        },
        {
          type: "button",
          label: "Reply to us",
          url: "mailto:{{supportEmail}}",
        },
        {
          type: "button",
          label: "Blocked link",
          url: "{{evilUrl}}",
        },
        {
          type: "image",
          url: "{{heroUrl}}",
          alt: "Card {{cardName}}",
          href: "{{evilUrl}}",
        },
        {
          type: "social",
          links: [
            { network: "website", url: "{{siteUrl}}" },
            { network: "x", url: "{{evilUrl}}" },
          ],
        },
      ],
      {
        firstName: "<script>Ada</script>",
        position: 12,
        inviterName: "Patrick",
        vipInviteUrl: "https://www.cmo.xyz/invite/?token=vip_abc",
        supportEmail: "hello@cmo.xyz",
        evilUrl: "javascript:alert(1)",
        heroUrl: "https://www.cmo.xyz/hero.png",
        cardName: "Golden CMO",
        siteUrl: "https://www.cmo.xyz",
      },
    );

    const rendered = await renderNewsletterEmail({
      newsletter: { name: "CMO.XYZ", brand: {} },
      issue: {
        subject: interpolateTemplateText(
          "You're in, {{firstName}}!",
          { firstName: "Ada" },
          { singleLine: true },
        ),
        template: "BUTTONS",
        content: blocks,
      },
      unsubscribeUrl: "#",
      showUnsubscribe: false,
    });

    expect(rendered.subject).toBe("You're in, Ada!");
    expect(rendered.html).toContain("&lt;script&gt;Ada&lt;/script&gt;");
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain(
      'href="https://www.cmo.xyz/invite/?token=vip_abc"',
    );
    expect(rendered.html).toContain('href="mailto:hello@cmo.xyz"');
    expect(rendered.html).not.toContain("javascript:");
    expect(rendered.html).toContain("Blocked link");
    expect(rendered.html).toContain('src="https://www.cmo.xyz/hero.png"');
    expect(rendered.html).not.toContain("Unsubscribe");
  });

  it("extracts sorted unique variable names across subject, preview, and blocks", () => {
    expect(
      extractTemplateVariables({
        subjectTemplate: "Hi {{firstName}} (#{{position}})",
        previewTextTemplate: "Use {{ referralUrl }}",
        content: [
          { type: "heading", level: 1, text: "Hello {{firstName}}" },
          { type: "button", label: "Go", url: "{{vipInviteUrl}}" },
          {
            type: "columns",
            columns: [
              { text: "{{user.company}}", imageUrl: "{{img}}" },
              { text: "Static" },
            ],
          },
        ],
      }),
    ).toEqual([
      "firstName",
      "img",
      "position",
      "referralUrl",
      "user.company",
      "vipInviteUrl",
    ]);
  });
});
