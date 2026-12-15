import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The token in a recovery email's unsubscribe link and `List-Unsubscribe`
 * header: who turns the reminders off, signed so nobody else can. It never
 * expires: an old email's link still works.
 */
const PURPOSE = "cmo-recovery-unsubscribe\0";

function signature(payload: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(PURPOSE)
    .update(payload)
    .digest("base64url");
}

export function signCmoRecoveryUnsubscribeToken(
  userId: string,
  secret: string,
): string {
  const payload = `v1.${Buffer.from(userId).toString("base64url")}`;
  return `${payload}.${signature(payload, secret)}`;
}

/** The user the token names, or null for a token Core did not sign. */
export function verifyCmoRecoveryUnsubscribeToken(
  token: string,
  secret: string,
): string | null {
  const [version, encoded, given, ...extra] = token.split(".");
  if (
    token.length > 512 ||
    version !== "v1" ||
    !encoded ||
    !given ||
    extra.length
  )
    return null;
  const expected = Buffer.from(signature(`v1.${encoded}`, secret));
  const actual = Buffer.from(given);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return null;
  const userId = Buffer.from(encoded, "base64url").toString();
  return userId || null;
}
