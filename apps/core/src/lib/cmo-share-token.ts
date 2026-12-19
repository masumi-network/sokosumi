import { createHmac, timingSafeEqual } from "node:crypto";
import { getEnv } from "@/config/env";

function signingKey(purpose: string): Buffer {
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET)
    .update(purpose)
    .digest();
}

/**
 * Signs a deterministic, unforgeable public share token. The purpose keys
 * the signature, so a token of one kind of link never opens another.
 */
export function signCmoShareToken(purpose: string, payload: object): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = createHmac("sha256", signingKey(purpose))
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${signature}`;
}

/**
 * The payload of a public share token, after a constant-time signature
 * comparison. Null for any malformed or tampered token. The caller checks
 * the payload's shape.
 */
export function openCmoShareToken(purpose: string, token: string): unknown {
  const trimmed = token.trim();
  const dot = trimmed.indexOf(".");
  if (dot <= 0 || dot !== trimmed.lastIndexOf(".")) return null;
  const encoded = trimmed.slice(0, dot);
  const signature = trimmed.slice(dot + 1);
  if (!encoded || !signature) return null;

  const expected = createHmac("sha256", signingKey(purpose))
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
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}
