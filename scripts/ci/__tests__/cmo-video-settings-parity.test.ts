// Lives here, not in apps/cmo: it reads Core and soko-bot files, and the cmo/web
// CI filter excludes apps/core/**, so a Core-only change would skip it there.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  STOCK_PRESENTERS,
  VOICEOVER_VOICES,
} from "../../../apps/cmo/src/lib/video-settings";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

describe("CMO video settings catalog parity", () => {
  it("matches Core's TALKING_VIDEO_PRESENTERS ids in order", () => {
    const talkingVideoSrc = readFileSync(
      path.join(REPO_ROOT, "apps/core/src/lib/image-studio/talking-video.ts"),
      "utf8",
    );
    const block = talkingVideoSrc.slice(
      talkingVideoSrc.indexOf("export const TALKING_VIDEO_PRESENTERS"),
      talkingVideoSrc.indexOf("export const DEFAULT_TALKING_VIDEO_VOICE"),
    );
    const coreIds = [...block.matchAll(/presenter\(\s*"([a-z]+)"/g)].map(
      (match) => match[1],
    );
    expect(coreIds.length).toBeGreaterThan(0);
    expect(STOCK_PRESENTERS.map((p) => p.id)).toEqual(coreIds);
  });

  it("matches @sokosumi/soko-bot SOKO_BOT_VOICEOVER_VOICES", () => {
    const toolContractsSrc = readFileSync(
      path.join(REPO_ROOT, "packages/soko-bot/src/tool-contracts.ts"),
      "utf8",
    );
    const match = toolContractsSrc.match(
      /SOKO_BOT_VOICEOVER_VOICES = \[([\s\S]*?)\] as const/,
    );
    const botVoices = [...(match?.[1] ?? "").matchAll(/"([A-Za-z]+)"/g)].map(
      (m) => m[1],
    );
    expect(botVoices.length).toBeGreaterThan(0);
    expect([...VOICEOVER_VOICES]).toEqual(botVoices);
  });
});
