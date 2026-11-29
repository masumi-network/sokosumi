import { describe, expect, it } from "vitest";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  composeSystemPrompt,
  composeTurnPreamble,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotVersion,
  PARALLEL_READS_GUIDANCE,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_VERSIONS,
  type SokoBotVersion,
  versionIntegrityProblems,
} from "../index.js";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";

function stripE16Meta(version: SokoBotVersion) {
  const {
    id: _id,
    name: _name,
    summary: _summary,
    createdAt: _createdAt,
    parallelReads: _parallelReads,
    ...rest
  } = version;
  return rest;
}

describe("E16 opt-in test versions on v40 and cmo-v27", () => {
  it("leaves defaults, control, loop-only, and every other version free of parallelReads", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).not.toBe("v40-e16");
    expect(CMO_SOKO_BOT_VERSION_ID).not.toBe("cmo-v27-e16");
    const e16Ids = new Set(["v40-e16", "cmo-v27-e16"]);
    for (const version of [
      ...SOKO_BOT_VERSIONS,
      ...SOKO_BOT_PRODUCT_VERSIONS,
    ]) {
      if (e16Ids.has(version.id)) {
        expect(version.parallelReads).toBe(true);
      } else {
        expect(version.parallelReads).toBeUndefined();
      }
    }
  });

  it("registers v40-e16 as a Soko Bot version and cmo-v27-e16 as a Cuso version", () => {
    expect(SOKO_BOT_VERSIONS.map((v) => v.id)).toContain("v40-e16");
    expect(SOKO_BOT_VERSIONS.map((v) => v.id)).not.toContain("cmo-v27-e16");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v27-e16");
    expect(CMO_SOKO_BOT_VERSION_IDS).not.toContain("v40-e16");
  });

  it.each([
    ["v40-e16", "v40"],
    ["cmo-v27-e16", "cmo-v27"],
  ] as const)(
    "%s is %s with parallelReads: true and nothing else changed",
    (id, baseId) => {
      const base = getSokoBotVersion(baseId);
      const variant = getSokoBotVersion(id);

      expect(variant.id).toBe(id);
      expect(variant.planLoop).toBe(true);
      expect(variant.parallelReads).toBe(true);
      expect(base.parallelReads).toBeUndefined();
      expect(stripE16Meta(variant)).toEqual(stripE16Meta(base));

      const variantCaps = applyVersionCapabilities(
        variant,
        SOKO_BOT_CAPABILITIES,
      );
      const baseCaps = applyVersionCapabilities(base, SOKO_BOT_CAPABILITIES);
      expect(variantCaps).toEqual(baseCaps);
      expect(versionIntegrityProblems(variant, variantCaps)).toEqual([]);

      const chatTurn = {
        clientTurnId: null,
        occasions: ["chat", "MANAGE_WORK"],
      } as const;
      const prodTurn = {
        clientTurnId: "cmo:production:1",
        occasions: ["production", "MANAGE_WORK"],
      } as const;
      const persona = { name: "Ada" } as never;
      const sharedPersona = { name: "Nova", shared: true } as never;

      const baseChatPrompt = composeSystemPrompt(base, persona, chatTurn);
      const variantChatPrompt = composeSystemPrompt(variant, persona, chatTurn);
      const baseProdPrompt = composeSystemPrompt(base, sharedPersona, prodTurn);
      const variantProdPrompt = composeSystemPrompt(
        variant,
        sharedPersona,
        prodTurn,
      );

      expect(baseChatPrompt).not.toContain(PARALLEL_READS_GUIDANCE);
      expect(variantChatPrompt).toContain(PARALLEL_READS_GUIDANCE);
      expect(
        variantChatPrompt.replace(`\n\n${PARALLEL_READS_GUIDANCE}`, ""),
      ).toBe(baseChatPrompt);

      expect(baseProdPrompt).not.toContain(PARALLEL_READS_GUIDANCE);
      expect(variantProdPrompt).toContain(PARALLEL_READS_GUIDANCE);
      expect(
        variantProdPrompt.replace(`\n\n${PARALLEL_READS_GUIDANCE}`, ""),
      ).toBe(baseProdPrompt);

      // Both v40 and cmo-v27 load skills on demand, so their system prompt
      // stays cache-invariant across personas and turn occasions.
      expect(variantChatPrompt).toBe(variantProdPrompt);

      expect(composeTurnPreamble(variant, persona, chatTurn)).toBe(
        composeTurnPreamble(base, persona, chatTurn),
      );
      expect(composeTurnPreamble(variant, sharedPersona, prodTurn)).toBe(
        composeTurnPreamble(base, sharedPersona, prodTurn),
      );
    },
  );
});
