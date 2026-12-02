import { describe, expect, it } from "vitest";
import { networkQueryKey } from "./network-query-key";

describe("networkQueryKey", () => {
  it("keeps Mainnet keys and shared scope values intact", () => {
    const legacy = [
      "history-search-corpus",
      "organization",
      "workspace",
      "query",
    ] as const;
    expect(networkQueryKey("mainnet", legacy)).toBe(legacy);
    expect(networkQueryKey("preprod", legacy)).toEqual([
      "network",
      "preprod",
      ...legacy,
    ]);
    expect(legacy).toEqual([
      "history-search-corpus",
      "organization",
      "workspace",
      "query",
    ]);
  });
});
