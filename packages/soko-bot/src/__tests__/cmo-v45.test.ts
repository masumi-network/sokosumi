import { describe, expect, it } from "vitest";
import { CMO_PRODUCTION_PAUSE_SKILL } from "../versions/cmo-production-pause-skill.js";
import { cmoChecksPostFaults } from "../versions/cmo-v45.js";
import {
  CMO_SOKO_BOT_VERSION_ID,
  getSokoBotVersion,
  SOKO_BOT_PRODUCT_VERSIONS,
} from "../versions/index.js";

describe("cmo-v45", () => {
  const cmoV44 = getSokoBotVersion("cmo-v44");
  const cmoV45 = getSokoBotVersion("cmo-v45");

  it("is cmo-v44, pause skill included, with Core's post fault checks, and no new hire starts on it yet", () => {
    expect(cmoV45.skills).toEqual(cmoV44.skills);
    expect(cmoV45.skills).toContain(CMO_PRODUCTION_PAUSE_SKILL);
    expect(cmoV45.systemPrompt).toBe(cmoV44.systemPrompt);
    expect(cmoV45.postFaultChecks).toBe(true);
    expect(CMO_SOKO_BOT_VERSION_ID).not.toBe("cmo-v45");
  });

  it("writes posts on its strong model instead of DeepSeek", () => {
    expect(cmoV44.postWriterModel).toBe("deepseek/deepseek-v4.1-flash");
    expect(cmoV45.postWriterModel).toBe(cmoV45.strongModel);
    expect(cmoV45.strongModel).toBe("openai/gpt-6.2-sol");
  });

  it("checks post faults on cmo-v45 only", () => {
    expect(cmoChecksPostFaults(cmoV45)).toBe(true);
    for (const version of SOKO_BOT_PRODUCT_VERSIONS.filter(
      (candidate) => candidate.id !== "cmo-v45",
    ))
      expect(cmoChecksPostFaults(version), version.id).toBe(false);
  });

  it("tells the owner what changed in CMO's words", () => {
    const owner = [
      cmoV45.summary,
      cmoV45.releaseNote,
      ...(cmoV45.whatsNew ?? []),
    ].join("\n");
    expect(owner).not.toMatch(/sokosumi|—/i);
  });
});
