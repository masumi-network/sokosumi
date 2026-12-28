import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SOKO_BOT_CAPABILITIES, type SokoBotCapability } from "../policy.js";
import {
  SOKO_BOT_TOOL_DESCRIPTIONS,
  sokoBotToolInputSchema,
} from "../tool-contracts.js";
import {
  CALL_TOOL_DESCRIPTION,
  CMO_CORE_CAPABILITIES,
  deferredToolOneLiner,
  deferredToolsPromptSection,
  FIND_TOOL_DESCRIPTION,
  SOKO_BOT_CORE_CAPABILITIES,
  sokoBotCallToolInputSchema,
  sokoBotFindToolInputSchema,
  splitDeferredCapabilities,
} from "../versions/deferred-tools.js";
import {
  applyVersionCapabilities,
  getSokoBotVersion,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_VERSIONS,
  sokoBotToolDescription,
} from "../versions/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";
import { checkVersionToolReferences } from "./support/skill-contracts.js";

const ALL_VERSIONS = [...SOKO_BOT_VERSIONS, ...SOKO_BOT_PRODUCT_VERSIONS];

function serializedToolChars(
  capabilities: readonly SokoBotCapability[],
  version: Parameters<typeof sokoBotToolDescription>[1],
): number {
  let total = 0;
  for (const cap of capabilities) {
    const schema = z.toJSONSchema(sokoBotToolInputSchema(cap, {}), {
      unrepresentable: "any",
    });
    total +=
      cap.length +
      sokoBotToolDescription(cap, version).length +
      JSON.stringify(schema).length;
  }
  return total;
}

describe("deferred long-tail tools (E17 / R7-B)", () => {
  it("keeps deferredTools enabled only on v40 to v43, cmo-v29, and cmo-v30 and off on all frozen versions", () => {
    expect(
      ALL_VERSIONS.filter((version) => version.deferredTools === true).map(
        (version) => version.id,
      ),
    ).toEqual([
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
  });

  it("keeps both core lists deduplicated, valid capabilities, and <= 30 offered tools", () => {
    const all = new Set<string>(SOKO_BOT_CAPABILITIES);
    for (const list of [SOKO_BOT_CORE_CAPABILITIES, CMO_CORE_CAPABILITIES]) {
      expect(new Set(list).size).toBe(list.length);
      for (const cap of list) {
        expect(all.has(cap), cap).toBe(true);
      }
    }

    const v36 = { ...getSokoBotVersion("v36"), deferredTools: true as const };
    const sokoSplit = splitDeferredCapabilities(
      v36,
      applyVersionCapabilities(v36, SOKO_BOT_CAPABILITIES),
    );
    expect(sokoSplit.core.length).toBeLessThanOrEqual(30);
    expect(sokoSplit.core).toContain("send_message");
    expect(sokoSplit.core).toContain("create_table");
    expect(sokoSplit.core).toContain("write_table_rows");
    expect(sokoSplit.core).toContain("generate_image");
    expect(sokoSplit.core).not.toContain("post_chat");
    expect(sokoSplit.deferred.length).toBeGreaterThan(100);

    const v34 = { ...getSokoBotVersion("v34"), deferredTools: true as const };
    const v34Split = splitDeferredCapabilities(
      v34,
      applyVersionCapabilities(v34, SOKO_BOT_CAPABILITIES),
    );
    expect(v34Split.core.length).toBeLessThanOrEqual(30);
    expect(v34Split.core).toContain("post_chat");
    expect(v34Split.core).toContain("create_table");
    expect(v34Split.core).toContain("write_table_rows");
    expect(v34Split.core).toContain("generate_image");
    expect(v34Split.core).not.toContain("send_message");

    const cmo = {
      ...getSokoBotVersion("cmo-v24"),
      deferredTools: true as const,
    };
    const cmoSplit = splitDeferredCapabilities(
      cmo,
      applyVersionCapabilities(cmo, SOKO_BOT_CAPABILITIES),
    );
    expect(cmoSplit.core.length).toBeLessThanOrEqual(30);
    expect(cmoSplit.core).toContain("list_social_post_statistics");
    expect(cmoSplit.deferred).toContain("save_strategy");
    expect(cmoSplit.deferred).toContain("save_brand_brain");
  });

  it.each([
    ["v45", "v44"],
    ["cmo-v35", "cmo-v34"],
  ])(
    "offers edited videos only on the new version %s with a discoverable summary",
    (id, prior) => {
      const version = getSokoBotVersion(id);
      const grants = applyVersionCapabilities(version, SOKO_BOT_CAPABILITIES);
      const previous = getSokoBotVersion(prior);
      const olderGrants = applyVersionCapabilities(
        previous,
        SOKO_BOT_CAPABILITIES,
      );
      expect(grants.sort()).toEqual(
        [...olderGrants, "generate_edited_video"].sort(),
      );
      for (const tool of ["generate_video", "get_video"] as const) {
        expect(sokoBotToolDescription(tool, version)).toContain(
          "generate_edited_video",
        );
        expect(sokoBotToolDescription(tool, previous)).not.toContain(
          "generate_edited_video",
        );
      }
      const { deferred } = splitDeferredCapabilities(version, grants);
      expect(deferredToolsPromptSection(deferred, version)).toContain(
        "generate_edited_video: Make a multi-shot product ad or a TikTok short",
      );
      const schema = sokoBotToolInputSchema("generate_edited_video", version);
      const commercial = {
        projectId: "p",
        maxCredits: 600,
        edit: { kind: "commercial", prompt: "Show the first booking" },
      };
      expect(schema.safeParse(commercial).success).toBe(true);
      expect(
        schema.safeParse({
          ...commercial,
          edit: { ...commercial.edit, forCmoMonth: true },
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          ...commercial,
          edit: { kind: "short", format: "voiceover" },
        }).success,
      ).toBe(false);
    },
  );

  it("returns every capability as core when deferredTools is off", () => {
    const v36 = getSokoBotVersion("v36");
    const offered = applyVersionCapabilities(v36, SOKO_BOT_CAPABILITIES);
    expect(splitDeferredCapabilities(v36, offered)).toEqual({
      core: offered,
      deferred: [],
    });
  });

  it("produces a deterministic, concise deferred index with bot-specific wording", () => {
    expect(deferredToolsPromptSection([], {})).toBe("");
    const section = deferredToolsPromptSection(
      ["save_brand_brain", "create_newsletter_issue"],
      { texts: "cmo" },
    );
    expect(section).toContain("# Deferred tools");
    expect(section).toContain("find_tool");
    expect(section).toContain("call_tool");
    expect(section).toMatch(/rather than falling back to plain chat text/i);
    expect(section.indexOf("- create_newsletter_issue:")).toBeLessThan(
      section.indexOf("- save_brand_brain:"),
    );
    const sameOrder = deferredToolsPromptSection(
      ["create_newsletter_issue", "save_brand_brain"],
      { texts: "cmo" },
    );
    expect(section).toBe(sameOrder);
    expect(
      deferredToolOneLiner(SOKO_BOT_TOOL_DESCRIPTIONS.save_brand_brain).length,
    ).toBeLessThanOrEqual(96);
  });

  it("cuts static tool prefix by well over 25% on both Soko Bot and Cuso", () => {
    const metaChars =
      "find_tool".length +
      FIND_TOOL_DESCRIPTION.length +
      JSON.stringify(
        z.toJSONSchema(sokoBotFindToolInputSchema, { unrepresentable: "any" }),
      ).length +
      "call_tool".length +
      CALL_TOOL_DESCRIPTION.length +
      JSON.stringify(
        z.toJSONSchema(sokoBotCallToolInputSchema, { unrepresentable: "any" }),
      ).length;

    for (const id of ["v36", "cmo-v24"] as const) {
      const version = {
        ...getSokoBotVersion(id),
        deferredTools: true as const,
      };
      const offered = applyVersionCapabilities(version, SOKO_BOT_CAPABILITIES);
      const { core, deferred } = splitDeferredCapabilities(version, offered);
      const fullChars = serializedToolChars(offered, version);
      const deferredChars =
        serializedToolChars(core, version) +
        metaChars +
        deferredToolsPromptSection(deferred, version).length;
      const reduction = (fullChars - deferredChars) / fullChars;
      expect(reduction, `${id} static tool reduction`).toBeGreaterThan(0.5);
    }
  });

  it("serializes every registered capability schema to JSON Schema without errors", () => {
    for (const capability of SOKO_BOT_CAPABILITIES) {
      const jsonSchema = z.toJSONSchema(
        sokoBotToolInputSchema(capability, {}),
        {
          unrepresentable: "any",
        },
      );
      expect(jsonSchema, capability).toBeTypeOf("object");
    }
  });

  it("passes version integrity and introduces zero tool contract drift when deferredTools is enabled", () => {
    for (const baseId of ["v36", "cmo-v24"] as const) {
      const base = getSokoBotVersion(baseId);
      const flagged = {
        ...base,
        deferredTools: true as const,
      };
      const offered = applyVersionCapabilities(flagged, SOKO_BOT_CAPABILITIES);
      expect(versionIntegrityProblems(flagged, offered)).toEqual([]);
      expect(checkVersionToolReferences([flagged])).toEqual(
        checkVersionToolReferences([base]),
      );
    }
  });
});
