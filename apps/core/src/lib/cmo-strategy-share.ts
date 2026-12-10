import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@/config/env";

const SHARE_TOKEN_PURPOSE = "cmo-strategy-share:v1";

const sharePayloadSchema = z.object({
  p: z.string().uuid(),
  s: z.string().uuid(),
});

export interface CmoStrategySharePayload {
  projectId: string;
  strategyId: string;
}

function signingKey(): Buffer {
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET)
    .update(SHARE_TOKEN_PURPOSE)
    .digest();
}

/**
 * Signs a deterministic, unforgeable public share token bound to a single
 * MarketingStrategy version of a CMO Project.
 */
export function signCmoStrategyShareToken(
  payload: CmoStrategySharePayload,
): string {
  const encoded = Buffer.from(
    JSON.stringify({ p: payload.projectId, s: payload.strategyId }),
    "utf8",
  ).toString("base64url");
  const signature = createHmac("sha256", signingKey())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${signature}`;
}

/**
 * Verifies a public CMO strategy share token with constant-time signature
 * comparison. Returns null for any malformed or tampered token.
 */
export function verifyCmoStrategyShareToken(
  token: string,
): CmoStrategySharePayload | null {
  const trimmed = token.trim();
  const dot = trimmed.indexOf(".");
  if (dot <= 0 || dot !== trimmed.lastIndexOf(".")) return null;
  const encoded = trimmed.slice(0, dot);
  const signature = trimmed.slice(dot + 1);
  if (!encoded || !signature) return null;

  const expected = createHmac("sha256", signingKey())
    .update(encoded)
    .digest("base64url");
  const actualBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (
    actualBuf.length !== expectedBuf.length ||
    !timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const raw = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    const parsed = sharePayloadSchema.safeParse(raw);
    if (!parsed.success) return null;
    return {
      projectId: parsed.data.p,
      strategyId: parsed.data.s,
    };
  } catch {
    return null;
  }
}

/** Public CMO.XYZ URL where anyone with the link can read the shared strategy. */
export function cmoStrategyShareUrl(token: string): string {
  const base = getEnv().CMO_APP_BASE_URL.replace(/\/+$/, "");
  return `${base}/share/strategy/${encodeURIComponent(token)}`;
}
