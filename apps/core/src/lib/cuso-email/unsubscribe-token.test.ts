import { describe, expect, it } from "vitest";
import {
  signCmoRecoveryUnsubscribeToken,
  verifyCmoRecoveryUnsubscribeToken,
} from "./unsubscribe-token";

const SECRET = "test-secret-that-is-long-enough";

describe("CMO recovery unsubscribe token", () => {
  it("names the user it was signed for", () => {
    const token = signCmoRecoveryUnsubscribeToken("user_1.a", SECRET);
    expect(verifyCmoRecoveryUnsubscribeToken(token, SECRET)).toBe("user_1.a");
  });

  it("refuses another secret, an edited user and junk", () => {
    const token = signCmoRecoveryUnsubscribeToken("user-1", SECRET);
    expect(verifyCmoRecoveryUnsubscribeToken(token, "other-secret")).toBeNull();
    const [version, , sig] = token.split(".");
    const edited = `${version}.${Buffer.from("user-2").toString("base64url")}.${sig}`;
    expect(verifyCmoRecoveryUnsubscribeToken(edited, SECRET)).toBeNull();
    expect(verifyCmoRecoveryUnsubscribeToken("v1.abc", SECRET)).toBeNull();
    expect(
      verifyCmoRecoveryUnsubscribeToken("x".repeat(600), SECRET),
    ).toBeNull();
  });
});
