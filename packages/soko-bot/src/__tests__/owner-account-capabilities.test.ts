import { describe, expect, it } from "vitest";
import {
  isSokoBotOwnerAccountCapability,
  SOKO_BOT_CAPABILITIES,
  SOKO_BOT_FREE_BUSY_CAPABILITIES,
  SOKO_BOT_OWNER_ACCOUNT_CAPABILITIES,
} from "../policy";

// Tools that look like they reach an owner's account but do not: the Project's
// content calendar, read from the Project rather than the owner's connections.
const REVIEWED_NOT_OWNER_ACCOUNT = ["read_calendar"];

describe("tools that reach the owner's connected accounts", () => {
  it("makes a new mail, inbox, calendar, integration or MCP tool an explicit decision", () => {
    const reachesAccount = SOKO_BOT_CAPABILITIES.filter((name) =>
      /mail|inbox|calendar|integration|mcp/.test(name),
    );
    const decided = new Set<string>([
      ...SOKO_BOT_OWNER_ACCOUNT_CAPABILITIES,
      ...SOKO_BOT_FREE_BUSY_CAPABILITIES,
      ...REVIEWED_NOT_OWNER_ACCOUNT,
    ]);
    expect(reachesAccount.filter((name) => !decided.has(name))).toEqual([]);
  });

  it("names only real tools, and keeps free/busy out of the denied set", () => {
    const all = new Set<string>(SOKO_BOT_CAPABILITIES);
    for (const name of [
      ...SOKO_BOT_OWNER_ACCOUNT_CAPABILITIES,
      ...SOKO_BOT_FREE_BUSY_CAPABILITIES,
    ])
      expect(all.has(name)).toBe(true);
    for (const name of SOKO_BOT_FREE_BUSY_CAPABILITIES)
      expect(isSokoBotOwnerAccountCapability(name)).toBe(false);
  });
});
