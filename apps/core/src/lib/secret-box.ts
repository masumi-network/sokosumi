import { hkdfSync } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { getEnv } from "@/config/env";

/** What a row stores for one encrypted value (ADR 0074). */
export interface SealedSecret {
  ciphertext: string;
  /** Which key wrote `ciphertext`, so a later key can replace this one. */
  keyId: string;
}

const KEY_ID = "auth-v1";

/**
 * Encrypts stored credentials of one kind. Each purpose derives its own key,
 * so a value sealed for one kind does not open as another. A published purpose
 * never changes: its rows would become unreadable.
 */
export function secretBox(purpose: "soko-bot-secret-v1" | "seo-connection-v1") {
  // Derived rather than reused, as the turn token's key is: this key opens
  // nothing Better Auth encrypts, and needs no separate provisioning.
  const sealingKey = () =>
    Buffer.from(
      hkdfSync("sha256", getEnv().BETTER_AUTH_SECRET, "sokosumi", purpose, 32),
    ).toString("hex");
  return {
    async seal(value: string): Promise<SealedSecret> {
      return {
        ciphertext: await symmetricEncrypt({ key: sealingKey(), data: value }),
        keyId: KEY_ID,
      };
    },
    /** The value, or a throw when another key or secret wrote the row. */
    async open(sealed: SealedSecret): Promise<string> {
      if (sealed.keyId !== KEY_ID)
        throw new Error(`Unknown ${purpose} key ${sealed.keyId}`);
      return symmetricDecrypt({ key: sealingKey(), data: sealed.ciphertext });
    },
  };
}
