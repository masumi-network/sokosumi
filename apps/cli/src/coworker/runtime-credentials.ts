import { createCoworkerHttpClient } from "../api/http-client.js";
import {
  type CredentialStore,
  createCredentialStore,
} from "../auth/secure-store.js";

export interface RuntimeCredential {
  apiKey: string;
}

type RuntimeStoreOptions = Pick<
  NonNullable<Parameters<typeof createCredentialStore>[0]>,
  "platform" | "entryFactory"
>;

function validateCoworkerId(coworkerId: string): void {
  if (
    typeof coworkerId !== "string" ||
    !coworkerId ||
    /\s/u.test(coworkerId) ||
    Buffer.from(coworkerId, "utf8").toString("utf8") !== coworkerId
  ) {
    throw new Error("Coworker ID is invalid");
  }
}

function validateKey(apiKey: unknown): string {
  if (typeof apiKey !== "string") {
    throw new Error("Runtime credential requires a coworker_* API key");
  }
  createCoworkerHttpClient({ apiKey });
  return apiKey;
}

function vaultError(): Error {
  return new Error(
    "OS credential vault is unavailable. Supply the Coworker key through --api-key-stdin from an operator-controlled secret reader.",
  );
}

export function createRuntimeCredentialStore(
  coworkerId: string,
  options: RuntimeStoreOptions = {},
): CredentialStore<RuntimeCredential> {
  validateCoworkerId(coworkerId);
  try {
    return createCredentialStore<RuntimeCredential>({
      ...options,
      serviceName: "sokosumi-coworker-runtime",
      accountName: `preprod:${Buffer.from(coworkerId, "utf8").toString("hex")}`,
    });
  } catch {
    throw vaultError();
  }
}

export function parseRuntimeKeyInput(
  input: string,
  coworkerId: string,
): string {
  validateCoworkerId(coworkerId);
  if (Buffer.byteLength(input, "utf8") > 16_384) {
    throw new Error("Runtime key input is too large");
  }
  const text = input.trim();
  if (!text.startsWith("{")) return validateKey(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(
      "Runtime key input must contain a Coworker key or its CLI JSON output",
    );
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !("coworkerId" in parsed) ||
    parsed.coworkerId !== coworkerId
  ) {
    throw new Error("Runtime key input belongs to a different Coworker");
  }
  if (
    !("apiKey" in parsed) ||
    !parsed.apiKey ||
    typeof parsed.apiKey !== "object" ||
    Array.isArray(parsed.apiKey) ||
    !("token" in parsed.apiKey)
  ) {
    throw new Error("Runtime key JSON requires apiKey.token");
  }
  return validateKey(parsed.apiKey.token);
}

export function readRuntimeCredential(
  coworkerId: string,
  store?: CredentialStore<RuntimeCredential>,
): string {
  validateCoworkerId(coworkerId);
  let credential: unknown;
  try {
    const runtimeStore = store ?? createRuntimeCredentialStore(coworkerId);
    if (runtimeStore.isSupported === false) throw vaultError();
    credential = runtimeStore.read();
  } catch {
    throw vaultError();
  }
  if (!credential) {
    throw new Error(
      "No runtime key is stored for this Coworker. Use runtime key-import or supply --api-key-stdin.",
    );
  }
  if (
    typeof credential !== "object" ||
    Array.isArray(credential) ||
    !("apiKey" in credential)
  ) {
    throw new Error("Stored runtime credential requires a coworker_* API key");
  }
  return validateKey(credential.apiKey);
}

export function saveRuntimeCredential(
  coworkerId: string,
  apiKey: string,
  store?: CredentialStore<RuntimeCredential>,
): void {
  validateCoworkerId(coworkerId);
  validateKey(apiKey);
  try {
    const runtimeStore = store ?? createRuntimeCredentialStore(coworkerId);
    if (runtimeStore.isSupported === false) throw vaultError();
    runtimeStore.write({ apiKey });
  } catch {
    throw vaultError();
  }
}

/** A chat runtime key, stored apart from Task keys under the target it was verified on. */
export interface ChatRuntimeCredential {
  apiKey: string;
  roomId: string;
  /** When Core stops accepting it; `coworkers setup` renews it ahead of time. Unknown for imported keys. */
  expiresAt?: string | null;
}

export interface ChatRuntimeTarget {
  /** The verified Core origin, such as `https://api.sokosumi.com`. */
  origin: string;
  network: "mainnet" | "preprod";
  coworkerId: string;
}

export function createChatRuntimeCredentialStore(
  target: ChatRuntimeTarget,
  options: RuntimeStoreOptions = {},
): CredentialStore<ChatRuntimeCredential> {
  validateCoworkerId(target.coworkerId);
  const account = [target.origin, target.network, target.coworkerId]
    .map((part) => Buffer.from(part, "utf8").toString("hex"))
    .join(":");
  try {
    return createCredentialStore<ChatRuntimeCredential>({
      ...options,
      serviceName: "sokosumi-coworker-chat-runtime",
      accountName: account,
    });
  } catch {
    throw vaultError();
  }
}

export function saveChatRuntimeCredential(
  credential: ChatRuntimeCredential,
  store: CredentialStore<ChatRuntimeCredential>,
): void {
  validateKey(credential.apiKey);
  try {
    if (store.isSupported === false) throw vaultError();
    store.write(credential);
  } catch {
    throw vaultError();
  }
}

export function readChatRuntimeCredential(
  store: CredentialStore<ChatRuntimeCredential>,
): ChatRuntimeCredential {
  let credential: unknown;
  try {
    if (store.isSupported === false) throw vaultError();
    credential = store.read();
  } catch {
    throw vaultError();
  }
  if (!credential) {
    throw new Error(
      "No chat runtime key is stored for this Coworker, Core origin and Network. Use runtime key-import --chat.",
    );
  }
  const { apiKey, roomId, expiresAt } =
    credential as Partial<ChatRuntimeCredential>;
  if (typeof roomId !== "string") {
    throw new Error("Stored chat runtime credential is invalid");
  }
  return {
    apiKey: validateKey(apiKey),
    roomId,
    expiresAt: typeof expiresAt === "string" ? expiresAt : null,
  };
}
