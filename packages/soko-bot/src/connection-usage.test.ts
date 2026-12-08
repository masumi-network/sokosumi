import { describe, expect, it } from "vitest";

import { CONNECTION_USAGE, connectionUsage } from "./connection-usage.js";
import {
  SOKO_BOT_INTEGRATION_PROVIDERS,
  SOKO_BOT_SLACK_CAPTURE_TOOLS,
  SOKO_BOT_X_CAPTURE_TOOLS,
} from "./integrations.js";

describe("connection usage map", () => {
  it("lists a use for every provider that has a reader", () => {
    // Providers with a dedicated reader in code: each needs a usage entry.
    for (const provider of [
      ...SOKO_BOT_INTEGRATION_PROVIDERS.map((provider) => provider.id),
      SOKO_BOT_SLACK_CAPTURE_TOOLS.provider,
      SOKO_BOT_X_CAPTURE_TOOLS.provider,
    ]) {
      expect(CONNECTION_USAGE[provider]?.length, provider).toBeGreaterThan(0);
    }
  });

  it("falls back to the Soko Bot for other toolkits", () => {
    expect(connectionUsage("notion").map((use) => use.feature)).toEqual([
      "soko-bot",
    ]);
  });
});
