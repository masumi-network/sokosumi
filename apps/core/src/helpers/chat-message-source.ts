import type { UserAuthenticationContext } from "@/middleware/auth";

export const DELEGATED_USER_CHAT_SOURCE = "delegated_user";

/**
 * Where a member message came from, as its metadata names it: `mcp` (an
 * external agent), `cmo_cli` (the CMO CLI), `email` (an email to Cuso) or
 * `delegated_user` (a user credential or impersonated session).
 * Null for a message typed in the app.
 */
export function chatMessageSource(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const source = (metadata as Record<string, unknown>).source;
  return typeof source === "string" ? source : null;
}

/** The owner's own Sokosumi chat action, including first-party app OAuth. */
export function isDirectChatUser(context: UserAuthenticationContext): boolean {
  return (
    !context.impersonatedBy &&
    (context.authenticationMethod === "session" ||
      (context.authenticationMethod === "oauth" &&
        context.firstPartyClient === true))
  );
}
