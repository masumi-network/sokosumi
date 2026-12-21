import { describe, expect, it } from "vitest";
import { manageBrandPicturesInputSchema } from "../brand-pictures.js";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  CMO_BRAND_PICTURES_SKILL,
  cmoManagesBrandPictures,
} from "../versions/cmo-brand-pictures-skill.js";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_ID,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
  SOKO_BOT_VERSIONS,
} from "../versions/index.js";

const FILE_ID = "3f0c2a4e-8f7f-4f0e-9d58-2a1f0d6f4b11";

describe("cmo-v43", () => {
  const cmoV42 = getSokoBotVersion("cmo-v42");
  const cmoV43 = getSokoBotVersion("cmo-v43");

  it("is cmo-v42 plus the brand pictures skill, and no new hire starts on it yet", () => {
    expect(cmoV43.skills).toEqual([...cmoV42.skills, CMO_BRAND_PICTURES_SKILL]);
    expect(cmoV43.systemPrompt).toBe(cmoV42.systemPrompt);
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v42");
  });

  it("offers manage_brand_pictures to cmo-v43 only", () => {
    expect(applyVersionCapabilities(cmoV43, SOKO_BOT_CAPABILITIES)).toContain(
      "manage_brand_pictures",
    );
    expect(cmoManagesBrandPictures(cmoV43)).toBe(true);
    for (const version of [cmoV42, ...SOKO_BOT_VERSIONS])
      expect(
        applyVersionCapabilities(version, SOKO_BOT_CAPABILITIES),
        version.id,
      ).not.toContain("manage_brand_pictures");
  });

  it("writes in CMO's words", () => {
    const { content } = getSokoBotSkillForVersion(
      CMO_BRAND_PICTURES_SKILL,
      cmoV43,
    );
    expect(content).not.toMatch(/sokosumi/i);
    expect(content).not.toContain("—");
  });

  it("sends a white logo to set_logo, not to the brand pictures", () => {
    const { content } = getSokoBotSkillForVersion(
      CMO_BRAND_PICTURES_SKILL,
      cmoV43,
    );
    expect(content).toContain("a white one for dark backgrounds too");
    expect(content).toContain("Never `save` a logo as a brand picture");
  });
});

describe("manage_brand_pictures input", () => {
  it("takes a file id, never a link", () => {
    expect(
      manageBrandPicturesInputSchema.safeParse({
        action: "set_logo",
        fileId: "https://example.com/logo.png",
      }).success,
    ).toBe(false);
    expect(
      manageBrandPicturesInputSchema.safeParse({
        action: "save",
        fileId: FILE_ID,
        description: "Blue bottle on a table",
        replacesFileId: FILE_ID,
      }).success,
    ).toBe(true);
  });

  it("needs a description of at most 80 characters", () => {
    for (const description of ["", "x".repeat(81)])
      expect(
        manageBrandPicturesInputSchema.safeParse({
          action: "save",
          fileId: FILE_ID,
          description,
        }).success,
      ).toBe(false);
  });
});
