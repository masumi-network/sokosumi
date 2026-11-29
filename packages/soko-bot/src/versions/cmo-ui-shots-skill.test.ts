import { describe, expect, it } from "vitest";
import { CMO_SKILLS } from "./cmo-skills.js";
import {
  CMO_UI_SHOTS,
  CMO_UI_SHOTS_SKILL,
  cmoMakesUiShots,
} from "./cmo-ui-shots-skill.js";
import { SOKO_BOT_PRODUCT_VERSIONS, SOKO_BOT_VERSIONS } from "./index.js";

describe("the UI perspective shots skill", () => {
  it("is a Cuso skill that keeps the original's MIT attribution", () => {
    expect(CMO_SKILLS.map((skill) => skill.id)).toContain(CMO_UI_SHOTS_SKILL);
    expect(CMO_UI_SHOTS.content).toContain(
      "Adapted from ui-perspective-shots by pritamux (MIT).",
    );
  });

  it("asks only for public pages of the brand's own site, in each network's shape", () => {
    expect(CMO_UI_SHOTS.content).toMatch(/brand's own site, public/);
    expect(CMO_UI_SHOTS.content).toMatch(/never a page behind a login/i);
    for (const shape of ["9:16", "16:9", "4:5", "1:1"])
      expect(CMO_UI_SHOTS.content).toContain(shape);
  });

  it("is behind its flag: no shipped Cuso or Soko Bot version lists it yet", () => {
    expect(cmoMakesUiShots([CMO_UI_SHOTS_SKILL])).toBe(true);
    // Cuso's versions are the product registry; SOKO_BOT_VERSIONS leaves them out.
    expect(SOKO_BOT_PRODUCT_VERSIONS.some((v) => v.id.startsWith("cmo-"))).toBe(
      true,
    );
    for (const version of [...SOKO_BOT_PRODUCT_VERSIONS, ...SOKO_BOT_VERSIONS])
      expect(cmoMakesUiShots(version.skills), version.id).toBe(false);
  });
});
