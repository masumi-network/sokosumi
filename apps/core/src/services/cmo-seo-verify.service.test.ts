import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));
vi.mock("./cmo-seo-audit.service", () => ({}));
vi.mock("@/services/seo-impact-record", () => ({}));

import { pageElementText } from "./cmo-seo-verify.service";

const html = `<html><head><title>Home</title>
<meta name="description" content="Old words"></head>
<body><h1>Hand-made oak tables</h1><p>Hand-made oak tables since 1990</p></body></html>`;

describe("pageElementText", () => {
  it("does not read a heading as the title", () => {
    expect(pageElementText(html, "title")).toBe("Home");
    expect(pageElementText(html, "heading")).toContain("Hand-made oak tables");
    expect(pageElementText(html, "description")).toContain("Old words");
    expect(pageElementText(html, "description")).not.toContain("oak");
  });
});
