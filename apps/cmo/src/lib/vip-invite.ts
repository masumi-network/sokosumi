/**
 * Carries a single-use CMO.XYZ VIP skip-the-waitlist token across OAuth
 * sign-up or sign-in so any email address or OS claims the invite cleanly.
 * Dropped by `proxy.ts` once Core redeems or rejects the token.
 */
export const VIP_INVITE_COOKIE = "cmo-vip-invite";

const VIP_TOKEN_RE = /^[a-z0-9_-]{4,120}$/i;
const VIP_INVITE_MAX_AGE = 60 * 60;

export function parseVipToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return VIP_TOKEN_RE.test(trimmed) ? trimmed : null;
}

export function vipInviteSetCookieHeader(
  token: string,
  requestUrl: string,
): string {
  const secure =
    process.env.NODE_ENV === "production" ||
    new URL(requestUrl).protocol === "https:";
  return [
    `${VIP_INVITE_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${VIP_INVITE_MAX_AGE}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}
