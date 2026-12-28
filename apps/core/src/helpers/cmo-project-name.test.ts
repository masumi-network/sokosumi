import { describe, expect, it } from "vitest";

import { cmoProjectName, projectBrandName } from "./cmo-project-name";

describe("cmoProjectName", () => {
  it("prefixes business names cleanly and caps length at 120 chars", () => {
    expect(cmoProjectName("nmkr.io")).toBe("CMO.xyz · nmkr.io");
    expect(cmoProjectName("a".repeat(130))).toHaveLength(120);
  });
});

describe("projectBrandName", () => {
  it("strips the internal CMO.xyz project prefix while leaving regular names intact", () => {
    expect(projectBrandName("CMO.xyz · nmkr.io")).toBe("nmkr.io");
    expect(projectBrandName("CMO.xyz · cmo.xyz")).toBe("cmo.xyz");
    expect(projectBrandName("cmo.xyz · acme.io")).toBe("acme.io");
    expect(projectBrandName("CMO.xyz · CMO.xyz · nmkr.io")).toBe("nmkr.io");
    expect(projectBrandName("  CMO.xyz · Acme  ")).toBe("Acme");
    expect(projectBrandName("Roastery")).toBe("Roastery");
    expect(projectBrandName("CMO.xyz")).toBe("CMO.xyz");
    expect(projectBrandName("CMO.xyz ·   ")).toBe("");
    expect(projectBrandName("CMO.xyz ·")).toBe("");
    expect(projectBrandName(null)).toBe("");
    expect(projectBrandName(undefined)).toBe("");
  });
});
