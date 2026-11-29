import { describe, expect, it } from "vitest";
import {
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotVersion,
  SOKO_BOT_VERSIONS,
  type SokoBotVersion,
} from "../index.js";

function withoutCombinedFields(version: SokoBotVersion) {
  const {
    id: _id,
    name: _name,
    summary: _summary,
    createdAt: _createdAt,
    effortFloor: _effortFloor,
    stallDetector: _stallDetector,
    ...rest
  } = version;
  return rest;
}

describe("v41 / cmo-v28: batch 4's winners combined", () => {
  it("is never a default and sits in the right fleet", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).not.toBe("v41");
    expect(CMO_SOKO_BOT_VERSION_ID).not.toBe("cmo-v28");
    expect(SOKO_BOT_VERSIONS.map((version) => version.id)).toContain("v41");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v28");
    expect(CMO_SOKO_BOT_VERSION_IDS).not.toContain("v41");
  });

  it.each([
    ["v41", "v40"],
    ["cmo-v28", "cmo-v27"],
  ] as const)(
    "%s is %s with the effort floor and the stall detector, nothing else",
    (id, baseId) => {
      const version = getSokoBotVersion(id);
      expect(version.id).toBe(id);
      expect(version.planLoop).toBe(true);
      expect(version.effortFloor).toBe(true);
      expect(version.stallDetector).toBe(true);
      expect(withoutCombinedFields(version)).toEqual(
        withoutCombinedFields(getSokoBotVersion(baseId)),
      );
    },
  );
});
