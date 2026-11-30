import { describe, expect, it } from "vitest";
import { isTableImage } from "./image-table.js";

describe("isTableImage", () => {
  it("takes photos and screenshots", () => {
    expect(isTableImage("image/jpeg", "menu.jpg")).toBe(true);
    expect(isTableImage("image/png", "sheet.png")).toBe(true);
    expect(isTableImage("image/webp", "list.webp")).toBe(true);
  });

  it("falls back to the name for a generic type", () => {
    expect(isTableImage("application/octet-stream", "menu.JPG")).toBe(true);
  });

  it("refuses what the model does not read", () => {
    expect(isTableImage("image/gif", "a.gif")).toBe(false);
    expect(isTableImage("image/svg+xml", "logo.svg")).toBe(false);
    expect(isTableImage("text/csv", "a.csv")).toBe(false);
  });
});
