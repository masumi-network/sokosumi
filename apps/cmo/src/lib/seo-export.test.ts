import { describe, expect, it } from "vitest";

import {
  markdownToHtmlDocument,
  markdownWithFrontmatter,
  seoExportStem,
} from "./seo-export";

describe("seo-export", () => {
  it("builds a clean filename stem from titles", () => {
    expect(seoExportStem("How to Automate B2B Marketing (2026)")).toBe(
      "how-to-automate-b2b-marketing-2026",
    );
    expect(seoExportStem("!!!")).toBe("seo-page");
  });

  it("extracts leading Description: lines into frontmatter and strips them from body", () => {
    const draft = [
      "Description: How long sourdough keeps and how to revive a loaf.",
      "",
      "# How long sourdough keeps",
      "",
      "Keep your loaf cut-side down.",
    ].join("\n");

    const md = markdownWithFrontmatter({
      title: 'Why "Sourdough" Lasts',
      keyword: "sourdough storage",
      markdown: draft,
    });
    expect(md).toContain('---\ntitle: "Why \\"Sourdough\\" Lasts"');
    expect(md).toContain(
      'description: "How long sourdough keeps and how to revive a loaf."',
    );
    expect(md).toContain('keyword: "sourdough storage"');
    expect(md).not.toContain("Description: How long");
    expect(md).toContain("# How long sourdough keeps");

    const html = markdownToHtmlDocument({
      title: "How long sourdough keeps",
      markdown: draft,
    });
    expect(html).toContain(
      '<meta name="description" content="How long sourdough keeps and how to revive a loaf.">',
    );
    expect(html).not.toContain("<p>Description:");
    expect(html).toContain("<h1>How long sourdough keeps</h1>");

    const already = "---\ntitle: Existing\n---\n\n# Body";
    expect(
      markdownWithFrontmatter({ title: "Ignored", markdown: already }),
    ).toBe(`${already}\n`);
  });

  it("renders semantic HTML5 including tables and code fences, and escapes XSS payloads", () => {
    const html = markdownToHtmlDocument({
      title: 'Launch <script>alert("x")</script>',
      markdown: [
        'Description: Compare "Acme" & others',
        "",
        "# Main Heading",
        "",
        "Intro with **bold**, *italic*, `code`, and [Docs](https://acme.io/docs).",
        "",
        "Bad link [click](javascript:alert(1)) and <img src=x onerror=alert(1)>.",
        "",
        "| Feature | Acme | Rival |",
        "| --- | --- | --- |",
        "| Price | **$99** | $299 |",
        "",
        "```html",
        "<script>bad()</script>",
        "```",
        "",
        "## Steps",
        "- First item",
        "- Second item",
        "",
        "1. Step one",
        "2. Step two",
        "",
        "> Customer quote here",
      ].join("\n"),
    });

    expect(html).toContain("<!doctype html>");
    expect(html).toContain(
      "<title>Launch &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</title>",
    );
    expect(html).toContain(
      '<meta name="description" content="Compare &quot;Acme&quot; &amp; others">',
    );
    expect(html).toContain("<h1>Main Heading</h1>");
    expect(html).toContain(
      '<strong>bold</strong>, <em>italic</em>, <code>code</code>, and <a href="https://acme.io/docs">Docs</a>.',
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain(
      "<table>\n  <thead>\n    <tr><th>Feature</th><th>Acme</th><th>Rival</th></tr>\n  </thead>\n  <tbody>\n    <tr><td>Price</td><td><strong>$99</strong></td><td>$299</td></tr>\n  </tbody>\n</table>",
    );
    expect(html).toContain(
      "<pre><code>&lt;script&gt;bad()&lt;/script&gt;</code></pre>",
    );
    expect(html).toContain(
      "<ul>\n  <li>First item</li>\n  <li>Second item</li>\n</ul>",
    );
    expect(html).toContain(
      "<ol>\n  <li>Step one</li>\n  <li>Step two</li>\n</ol>",
    );
    expect(html).toContain(
      "<blockquote><p>Customer quote here</p></blockquote>",
    );
  });
});
