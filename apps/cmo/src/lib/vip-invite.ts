/**
 * Carries a single-use CMO.XYZ VIP skip-the-waitlist token across OAuth
 * sign-up or sign-in so any email address or OS claims the invite cleanly.
 * Dropped by `proxy.ts` once Core redeems or rejects the token.
 */
export const VIP_INVITE_COOKIE = "cmo-vip-invite";

/**
 * Carries an in-app CMO.XYZ referral code across www.cmo.xyz/pricing and OAuth
 * sign-up/sign-in so the recipient gets their first month free and the
 * referrer earns a free month when they subscribe.
 */
export const REFERRAL_COOKIE = "cmo_ref";

const VIP_TOKEN_RE = /^[a-z0-9_-]{4,120}$/i;
const REFERRAL_CODE_RE = /^[a-z0-9_-]{3,80}$/i;
const VIP_INVITE_MAX_AGE = 60 * 60;
const REFERRAL_MAX_AGE = 30 * 24 * 60 * 60;

export function parseVipToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return VIP_TOKEN_RE.test(trimmed) ? trimmed : null;
}

export function parseReferralCode(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return REFERRAL_CODE_RE.test(trimmed) ? trimmed : null;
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

export function referralSetCookieHeader(
  code: string,
  requestUrl: string,
): string {
  const url = new URL(requestUrl);
  const secure =
    process.env.NODE_ENV === "production" || url.protocol === "https:";
  const domain = /(^|\.)cmo\.xyz$/i.test(url.hostname)
    ? "Domain=.cmo.xyz"
    : null;
  return [
    `${REFERRAL_COOKIE}=${encodeURIComponent(code)}`,
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${REFERRAL_MAX_AGE}`,
    ...(domain ? [domain] : []),
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}
