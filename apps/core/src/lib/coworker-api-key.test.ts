import { describe, expect, it } from "vitest";

import { hashApiKey } from "./coworker-api-key.js";

describe("hashApiKey", () => {
  // Stored hashes are looked up by equality: a changed format locks out every
  // issued key. The literal is SHA-256, unpadded base64url.
  it("keeps the stored hash format", async () => {
    await expect(hashApiKey("coworker_golden-vector")).resolves.toBe(
      "snHbfa3WD6uDrDMVlWrUijo1LCD4Szys1pwxmPcGJmQ",
    );
  });
});
