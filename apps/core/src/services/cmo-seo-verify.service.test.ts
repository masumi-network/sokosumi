import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));
vi.mock("./cmo-seo-audit.service", () => ({}));
vi.mock("@/services/seo-impact-record", () => ({}));

import { pageElementTexts } from "./cmo-seo-verify.service";

const html = `<html><head><title>Home</title>
<meta name="description" content="Old words"></head>
<body><svg><title>Oak tables</title></svg><h1>Oak</h1><h2>Tables</h2></body></html>`;

describe("pageElementTexts", () => {
  it("reads the document title, not a heading or a drawing's title", () => {
    expect(pageElementTexts(html, "title")).toEqual(["Home"]);
  });

  it("keeps each heading apart, so two do not read as one", () => {
    expect(pageElementTexts(html, "heading")).toEqual(["Oak", "Tables"]);
    expect(pageElementTexts(html, "description")).toEqual(["Old words"]);
  });
});
