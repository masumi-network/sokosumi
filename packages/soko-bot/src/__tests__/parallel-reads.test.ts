import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  applyVersionCapabilities,
  composeSystemPrompt,
  composeTurnPreamble,
  getSokoBotVersion,
  PARALLEL_READS_GUIDANCE,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_VERSIONS,
  type SokoBotVersion,
} from "../versions/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";
import {
  checkCardAndFieldReferences,
  checkUnknownToolNames,
} from "./support/skill-contracts.js";

const ALL_REGISTERED_VERSIONS = [
  ...SOKO_BOT_VERSIONS,
  ...SOKO_BOT_PRODUCT_VERSIONS,
];

describe("parallelReads version flag (E16 / R7-A)", () => {
  it("is enabled only on v40 to v43, cmo-v29, and cmo-v30 and leaves all frozen versions unchanged", () => {
    const optedIn = new Set([
      "v40",
      "v41",
      "v42",
      "v43",
      "v44",
      "v45",
      "v46",
      "cmo-v29",
      "cmo-v30",
      "cmo-v31",
      "cmo-v32",
      "cmo-v33",
      "cmo-v34",
      "cmo-v35",
      "cmo-v36",
      "cmo-v37",
      "cmo-v38",
      "cmo-v39",
      "cmo-v40",
      "cmo-v41",
      "cmo-v42",
      "cmo-v43",
      "cmo-v44",
      "cmo-v45",
      "cmo-v46",
    ]);
    for (const version of ALL_REGISTERED_VERSIONS) {
      if (optedIn.has(version.id)) {
        expect(version.parallelReads, version.id).toBe(true);
        expect(composeSystemPrompt(version), version.id).toContain(
          PARALLEL_READS_GUIDANCE,
        );
      } else {
        expect(version.parallelReads, `${version.id} must stay unflagged`).toBe(
          undefined,
        );
        expect(composeSystemPrompt(version), version.id).not.toContain(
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
