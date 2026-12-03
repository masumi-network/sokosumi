import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import SeoBotPage, { metadata } from "./page";

describe("SEO bot page", () => {
  it("names the crawler's user agent, its robots.txt token and a contact", async () => {
    const { container } = render(await SeoBotPage());
    const text = container.textContent ?? "";
    expect(text).toContain(
      "Mozilla/5.0 (compatible; SokosumiSeoBot/1.0; +https://app.sokosumi.com/bots/seo-bot)",
    );
    expect(text).toContain("User-agent: sokosumiseobot");
    expect(text).toContain("info@sokosumi.com");
  });

  it("is about the crawler", () => {
    expect(metadata.title).toBe("SokosumiSeoBot");
  });
});
