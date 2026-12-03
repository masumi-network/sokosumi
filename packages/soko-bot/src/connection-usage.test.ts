import { describe, expect, it } from "vitest";

import {
  CONNECTION_USAGE,
  connectionProvidersWithReaders,
  connectionUsage,
} from "./connection-usage.js";

describe("connection usage map", () => {
  it("lists a use for every provider that has a reader", () => {
    for (const provider of connectionProvidersWithReaders()) {
      expect(CONNECTION_USAGE[provider]?.length, provider).toBeGreaterThan(0);
    }
  });

  it("falls back to the Soko Bot for other toolkits", () => {
    expect(connectionUsage("notion").map((use) => use.feature)).toEqual([
      "soko-bot",
    ]);
  });
});
