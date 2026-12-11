import prisma from "@/lib/db/prisma";

/**
 * Whether a normalized email address (or its `@domain`) matches an allowlist
 * parsed from Core's env (`CMO_HIRE_ALLOWLIST` and the like).
 */
export function emailMatchesAllowlist(
  rawEmail: string,
  allowlist: readonly string[],
): boolean {
  if (allowlist.length === 0) return false;
  const email = rawEmail.trim().toLowerCase();
  if (!email) return false;
  const at = email.lastIndexOf("@");
  if (at === -1) return false;
  const domain = email.slice(at);
  return allowlist.some((entry) => entry === email || entry === domain);
}

/**
 * Whether the email Core holds for this person, or its `@domain`, is on an
 * allowlist parsed by Core's env (`CMO_HIRE_ALLOWLIST` and the like). With
 * `requireVerifiedEmail` only a verified address counts: anyone can register
 * an unverified one at a listed domain.
 */
export async function isOnEmailAllowlist(
  userId: string,
  allowlist: readonly string[],
  options: { requireVerifiedEmail?: boolean } = {},
): Promise<boolean> {
  if (allowlist.length === 0) return false;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true },
  });
  if (options.requireVerifiedEmail && user?.emailVerified !== true) {
    return false;
  }
  if (!user?.email) return false;
  return emailMatchesAllowlist(user.email, allowlist);
}
