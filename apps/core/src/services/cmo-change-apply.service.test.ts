import { describe, expect, it } from "vitest";
import { cmoPostDestinationKey } from "./cmo-change-apply.service";

describe("cmoPostDestinationKey", () => {
  it("keys non-shaped main posts by (entryId, provider) while preserving format on shaped videos and videoOf copies", () => {
    expect(cmoPostDestinationKey("e1", "x", "post")).toBe(
      cmoPostDestinationKey("e1", "x", "image"),
    );
    expect(cmoPostDestinationKey("e1", "x", "post")).toBe(
      cmoPostDestinationKey("e1", "x", "reply"),
    );
    expect(cmoPostDestinationKey("e1", "x", "post")).not.toBe(
      cmoPostDestinationKey("e1", "linkedin", "post"),
    );
    // Shaped video formats remain distinct on the same network.
    expect(cmoPostDestinationKey("v1", "youtube", "short")).not.toBe(
      cmoPostDestinationKey("v1", "youtube", "video"),
    );
    // videoOf copies remain distinct from mains and preserve normalized format.
    expect(
      cmoPostDestinationKey("v1@tiktok", "tiktok", "video", "v1"),
    ).not.toBe(cmoPostDestinationKey("v1", "tiktok", "video"));
  });
});
