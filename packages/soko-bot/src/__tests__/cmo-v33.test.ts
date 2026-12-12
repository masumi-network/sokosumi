import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  SHARED_MEMBER_ASKER_RULE,
  TEAMMATE_ASKER_RULE,
} from "../versions/cmo-v33.js";
import {
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  composeSystemPrompt,
  composeTurnPreamble,
  getSokoBotVersion,
} from "../versions/index.js";

const shared = { name: "Cuso", ownerName: null, shared: true };

describe("cmo-v33", () => {
  const cmoV32 = getSokoBotVersion("cmo-v32");
  const cmoV33 = getSokoBotVersion("cmo-v33");

  it("stays frozen after cmo-v35 becomes the hire default and only adds the shared asker rule", () => {
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v35");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v33");
    expect(cmoV33.profile).toBe("cmo");
    expect(cmoV33.skills).toEqual(cmoV32.skills);
    expect(cmoV33.model).toBe(cmoV32.model);
    expect(cmoV33.systemPrompt).toBe(
      cmoV32.systemPrompt.replace(
        TEAMMATE_ASKER_RULE,
        SHARED_MEMBER_ASKER_RULE,
      ),
    );
    for (const line of [
      cmoV33.name,
      cmoV33.summary,
      cmoV33.releaseNote,
      ...(cmoV33.whatsNew ?? []),
    ]) {
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    }
    for (const line of cmoV33.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
    }
  });

  it("tells Cuso the member who asks is the one he works for, in his only room", () => {
    const turn = { clientTurnId: null, occasions: ["chat", "MANAGE_WORK"] };
    const prompt = `${composeSystemPrompt(cmoV33, shared, turn as never)}\n${composeTurnPreamble(cmoV33, shared, turn as never)}`;
    expect(prompt).toContain(SHARED_MEMBER_ASKER_RULE);
    expect(prompt).not.toMatch(/ask your owner|direct chat/i);
  });

  it("leaves cmo-v32 as it was", () => {
    expect(cmoV32.systemPrompt).toContain(TEAMMATE_ASKER_RULE);
    expect(cmoV32.systemPrompt).not.toContain(SHARED_MEMBER_ASKER_RULE);
  });
});
