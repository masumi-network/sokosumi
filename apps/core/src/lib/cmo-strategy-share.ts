import { z } from "zod";
import { getEnv } from "@/config/env";
import { openCmoShareToken, signCmoShareToken } from "./cmo-share-token";

const SHARE_TOKEN_PURPOSE = "cmo-strategy-share:v1";

const sharePayloadSchema = z.object({
  p: z.string().uuid(),
  s: z.string().uuid(),
});

export interface CmoStrategySharePayload {
  projectId: string;
  strategyId: string;
}

/**
 * Signs a deterministic, unforgeable public share token bound to a single
 * MarketingStrategy version of a CMO Project.
 */
export function signCmoStrategyShareToken(
  payload: CmoStrategySharePayload,
): string {
  return signCmoShareToken(SHARE_TOKEN_PURPOSE, {
    p: payload.projectId,
    s: payload.strategyId,
  });
}

/**
 * Verifies a public CMO strategy share token with constant-time signature
 * comparison. Returns null for any malformed or tampered token.
 */
export function verifyCmoStrategyShareToken(
  token: string,
): CmoStrategySharePayload | null {
  const parsed = sharePayloadSchema.safeParse(
    openCmoShareToken(SHARE_TOKEN_PURPOSE, token),
  );
  if (!parsed.success) return null;
  return {
    projectId: parsed.data.p,
    strategyId: parsed.data.s,
  };
}

/** Public CMO.XYZ URL where anyone with the link can read the shared strategy. */
export function cmoStrategyShareUrl(token: string): string {
  const base = getEnv().CMO_APP_BASE_URL.replace(/\/+$/, "");
  return `${base}/share/strategy/${encodeURIComponent(token)}`;
}
