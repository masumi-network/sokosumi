import { describe, expect, it } from "vitest";

import {
  findBackgroundColor,
  findImages,
  findLogo,
  siteNameFrom,
} from "./brand-visual";

describe("brand visual", () => {
  it("extracts default page background while ignoring dormant dark themes and transparent rules", () => {
    expect(
      findBackgroundColor(
        "<html><body></body></html>",
        ".dark{--background:#111111}:root{--background:#ffffff}body{background:var(--background)}",
      ),
    ).toBe("#ffffff");

    expect(
      findBackgroundColor(
        '<html class="dark"><body></body></html>',
        ":root{--background:#ffffff}.dark{--background:#111111}body{background:var(--background)}",
      ),
    ).toBe("#111111");

    expect(
      findBackgroundColor(
        "<html><body></body></html>",
        '.dark body { background-color: #0a0a0a; } html[data-theme="dark"] body { background: #09090b; }',
      ),
    ).toBeNull();

    expect(
      findBackgroundColor(
        "<html><body></body></html>",
        "body { background-color: rgba(0, 0, 0, 0); } html { background: #00000000; }",
      ),
    ).toBeNull();

    expect(
      findBackgroundColor(
        '<html><head><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0a0a"><meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff"></head><body></body></html>',
        "",
      ),
    ).toBe("#ffffff");

    expect(
      findBackgroundColor(
        "<html><body></body></html>",
        "@layer base { :root { --background: #111111; } body { background: var(--background); } }",
      ),
    ).toBe("#111111");
  });
  it("finds the logo image, else the touch icon", () => {
    const base = "https://acme.io/";
    expect(
      findLogo('<img class="site-logo" src="/img/logo.svg" alt="Acme">', base),
    ).toBe("https://acme.io/img/logo.svg");
    expect(
      findLogo('<link rel="apple-touch-icon" href="/icon-180.png">', base),
    ).toBe("https://acme.io/icon-180.png");
    expect(findLogo("<p>No images</p>", base)).toBeNull();
    expect(
      findLogo(
        '<img src="https://status.example.com/badge/v2" alt="Status logo"><img src="https://logos.cdn.com/globex-logo.svg" alt="Globex logo">',
        base,
      ),
    ).toBeNull();
  });

  it("skips a logo the site serves for someone else", () => {
    const base = "https://www.nmkr.io/";
    expect(
      findLogo(
        '<img src="/assets/80a8.svg" alt="cardano logo" class="chain-icon"><img src="/assets/nmkr.svg" alt="NMKR logo" class="logo">',
        base,
      ),
    ).toBe("https://www.nmkr.io/assets/nmkr.svg");
    expect(
      findLogo(
        '<img src="/assets/80a8.svg" alt="cardano logo"><link rel="apple-touch-icon" href="/touch.png">',
        base,
      ),
    ).toBe("https://www.nmkr.io/touch.png");
    expect(
      findLogo('<img class="logo" src="/l.svg" alt="Go to homepage">', base),
    ).toBe("https://www.nmkr.io/l.svg");
    expect(
      findLogo(
        '<img src="/assets/80a8.svg" alt="cardano logo"><img src="/assets/c3f4.svg" alt="nmkr">',
        base,
      ),
    ).toBe("https://www.nmkr.io/assets/c3f4.svg");
    expect(
      findLogo(
        '<img src="https://app.sokosumi.com/images/logos/serviceplan-logo.png" alt="Serviceplan Group"><link rel="apple-touch-icon" href="/touch.png">',
        "https://www.sokosumi.com/",
      ),
    ).toBe("https://www.sokosumi.com/touch.png");
  });

  it("names the business from the title part that matches the domain", () => {
    const base = "https://www.tartinebakery.com/";
    expect(
      siteNameFrom(
        "<title>About Us &#8211; Tartine Bakery</title>",
        "https://www.tartinebakery.com/pages/about",
      ),
    ).toBe("Tartine Bakery");
    expect(
      siteNameFrom(
        '<meta property="og:site_name" content="Ben &amp; Jerry&#39;s">',
        base,
      ),
    ).toBe("Ben & Jerry's");
    expect(
      siteNameFrom(
        "<title>Plausible Analytics | Simple, privacy-friendly analytics</title>",
        "https://plausible.io/",
      ),
    ).toBe("Plausible Analytics");
    expect(
      siteNameFrom(
        `<title>Tartine Bakery &#8211; ${"A long tagline. ".repeat(12)}</title>`,
        base,
      ),
    ).toBe("Tartine Bakery");
    expect(siteNameFrom("<title>Welcome</title>", base)).toBe("Welcome");
    expect(siteNameFrom("<p>No title</p>", base)).toBeNull();
  });

  it("finds photos and skips logos, icons and pixels", () => {
    const html = `
      <meta property="og:image" content="https://cdn.acme.io/share.jpg">
      <img src="/img/logo.png" alt="Acme">
      <img src="/img/bread.jpg" alt="Morning bun">
      <img src="/img/tiny.jpg" width="40">
      <img src="/img/arrow.svg">
      <img data-src="//cdn.acme.io/oven.webp" class="lazy">`;
    expect(findImages(html, "https://acme.io/")).toEqual([
      "https://cdn.acme.io/share.jpg",
      "https://acme.io/img/bread.jpg",
      "https://cdn.acme.io/oven.webp",
    ]);
  });
});
