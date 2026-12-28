import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

export const NETWORK_AUTH_ERROR_SPECS = [
  {
    kind: CORE_API_ERROR_KINDS.PREPROD_OFF,
    status: 403,
    messageKey: "Messages.preprodOff",
  },
  {
    kind: CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
    status: 403,
    messageKey: "Messages.preprodAccessRequired",
  },
  {
    kind: CORE_API_ERROR_KINDS.NETWORK_UNKNOWN,
    status: 400,
    messageKey: "Messages.networkUnknown",
  },
] as const;

export type NetworkAuthErrorMessageKey =
  (typeof NETWORK_AUTH_ERROR_SPECS)[number]["messageKey"];

/**
 * Maps code-less Core `/auth` Network refusals to their `App.Account.ApiKeys`
 * translation key, leaving coded Better Auth errors and other failures untouched.
 */
export function getNetworkAuthErrorMessageKey(
  error: unknown,
): NetworkAuthErrorMessageKey | null {
  if (typeof error !== "object" || error === null || Array.isArray(error)) {
    return null;
  }

  const candidate = error as {
    code?: unknown;
    kind?: unknown;
    status?: unknown;
  };

  if (typeof candidate.code === "string" && candidate.code.length > 0) {
    return null;
  }

  if (
    typeof candidate.kind !== "string" ||
    typeof candidate.status !== "number"
  ) {
    return null;
  }

  for (const spec of NETWORK_AUTH_ERROR_SPECS) {
    if (candidate.kind === spec.kind && candidate.status === spec.status) {
      return spec.messageKey;
    }
  }

  return null;
}
