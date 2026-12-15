import { describe, expect, it } from "vitest";
import { isOmiBetaUserEmail, OMI_BETA_ALLOWED_EMAIL } from "./omi.js";

describe("isOmiBetaUserEmail", () => {
  it("accepts the beta owner email case-insensitively", () => {
    expect(isOmiBetaUserEmail(OMI_BETA_ALLOWED_EMAIL)).toBe(true);
    expect(isOmiBetaUserEmail("Patrick@NMKR.io")).toBe(true);
    expect(isOmiBetaUserEmail("  patrick@nmkr.io  ")).toBe(true);
  });

  it("rejects every other email or empty value", () => {
    expect(isOmiBetaUserEmail("other@nmkr.io")).toBe(false);
    expect(isOmiBetaUserEmail("patrick@nmkr.io.evil.com")).toBe(false);
    expect(isOmiBetaUserEmail("patrick+test@nmkr.io")).toBe(false);
    expect(isOmiBetaUserEmail("")).toBe(false);
    expect(isOmiBetaUserEmail(null)).toBe(false);
    expect(isOmiBetaUserEmail(undefined)).toBe(false);
  });
});
