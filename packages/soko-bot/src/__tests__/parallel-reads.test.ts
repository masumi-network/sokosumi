import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_ID,
  composeSystemPrompt,
  composeTurnPreamble,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotVersion,
  PARALLEL_READS_GUIDANCE,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_VERSIONS,
  type SokoBotVersion,
} from "../versions/index.js";
import { versionIntegrityProblems } from "../versions/integrity.js";
import {
  checkCardAndFieldReferences,
  checkUnknownToolNames,
} from "../versions/skill-contracts.js";

const ALL_REGISTERED_VERSIONS = [
  ...SOKO_BOT_VERSIONS,
  ...SOKO_BOT_PRODUCT_VERSIONS,
];

const OPT_IN_E16_TEST_VERSIONS = new Set(["v40-e16", "cmo-v27-e16"]);

describe("parallelReads version flag (E16 / R7-A)", () => {
  it("is enabled only on opt-in E16 test versions and disabled on every default and live version", () => {
    expect(OPT_IN_E16_TEST_VERSIONS.has(DEFAULT_SOKO_BOT_VERSION_ID)).toBe(
      false,
    );
    expect(OPT_IN_E16_TEST_VERSIONS.has(CMO_SOKO_BOT_VERSION_ID)).toBe(false);
    for (const version of ALL_REGISTERED_VERSIONS) {
      if (OPT_IN_E16_TEST_VERSIONS.has(version.id)) {
        expect(version.parallelReads, `${version.id} must opt in`).toBe(true);
        expect(composeSystemPrompt(version)).toContain(PARALLEL_READS_GUIDANCE);
      } else {
        expect(version.parallelReads, `${version.id} must stay unflagged`).toBe(
          undefined,
        );
        expect(composeSystemPrompt(version)).not.toContain(
          PARALLEL_READS_GUIDANCE,
        );
      }
    }
  });

  it.each(["v37", "cmo-v24", "cmo-v25"] as const)(
    "adds the identical parallel-reads guidance to %s only when parallelReads is true",
    (baseId) => {
      const base = getSokoBotVersion(baseId);
      const flagged: SokoBotVersion = { ...base, parallelReads: true };

      const basePrompt = composeSystemPrompt(base);
      const flaggedPrompt = composeSystemPrompt(flagged);

      expect(basePrompt).not.toContain(PARALLEL_READS_GUIDANCE);
      expect(flaggedPrompt).toContain(PARALLEL_READS_GUIDANCE);
      expect(flaggedPrompt).toContain("same step");
      expect(flaggedPrompt).toContain("writes and external actions");
      expect(composeTurnPreamble(flagged)).toBe(composeTurnPreamble(base));

      const tools = applyVersionCapabilities(flagged, SOKO_BOT_CAPABILITIES);
      expect(versionIntegrityProblems(flagged, tools)).toEqual([]);
    },
  );

  it("keeps the static system prompt cache-invariant across personas and turn occasions on skillsOnDemand versions", () => {
    const flagged: SokoBotVersion = {
      ...getSokoBotVersion("cmo-v24"),
      parallelReads: true,
    };

    const chatPrompt = composeSystemPrompt(
      flagged,
      { name: "Cuso A", shared: true },
      { clientTurnId: "chat:1", occasions: ["chat"] },
    );
    const eventPrompt = composeSystemPrompt(
      flagged,
      { name: "Cuso B", shared: false },
      { clientTurnId: "event:1", occasions: ["production"] },
    );

    expect(chatPrompt).toBe(eventPrompt);
    expect(chatPrompt).toContain(PARALLEL_READS_GUIDANCE);
  });

  it("uses no tool names or card kinds in PARALLEL_READS_GUIDANCE", () => {
    const source = [
      { label: "parallel-reads", content: PARALLEL_READS_GUIDANCE },
    ];
    expect(checkUnknownToolNames(source)).toEqual([]);
    expect(checkCardAndFieldReferences(source)).toEqual([]);
  });
});
