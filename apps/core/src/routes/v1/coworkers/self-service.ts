import { forbidden } from "@/helpers/error";

/**
 * Self-service Coworkers: anyone who administers a Vendor may create a private,
 * chat-only Coworker with no provider URL that only their own local runtime
 * (`sokosumi runtime serve`) answers. Platform admins set everything else.
 * These checks keep a non-admin's Coworker inside that shape, at creation and
 * on every later PATCH, so it cannot be upgraded to a provider or Task Coworker.
 */

const CHAT_ONLY_MESSAGE =
  "A Coworker answered by your own runtime is chat only. A platform admin sets other capabilities and a provider URL.";

function isChatOnly(capabilities: readonly string[]): boolean {
  return capabilities.length === 1 && capabilities[0] === "chat";
}

/** What a non-admin may send to `POST /v1/coworkers`. */
export function requireSelfServiceCreate(
  body: {
    priority?: number;
    baseURL?: string | null;
    capabilities: readonly string[];
    chatRuntimeOwnerUserId?: string;
  },
  userId: string,
): void {
  if (body.priority !== undefined) {
    throw forbidden("Only platform admins set a Coworker's priority");
  }
  if (body.baseURL) throw forbidden(CHAT_ONLY_MESSAGE);
  if (body.capabilities.length > 0 && !isChatOnly(body.capabilities)) {
    throw forbidden(CHAT_ONLY_MESSAGE);
  }
  if (
    body.chatRuntimeOwnerUserId !== undefined &&
    body.chatRuntimeOwnerUserId !== userId
  ) {
    throw forbidden("You can only make yourself the runtime owner");
  }
}

/**
 * What a non-admin manager may send to `PATCH /v1/coworkers/{id}`. Admin-only
 * fields (priority) are checked by the caller. A runtime owner may be set only
 * to the caller, only on a chat-only Coworker with no provider URL, and only
 * while it has no other owner. Once a Coworker has a runtime owner, only an
 * admin may clear the owner, set a provider URL or change its capabilities
 * away from chat only.
 */
export function requireSelfServicePatch(
  existing: {
    baseURL: string | null;
    capabilities: readonly string[];
    chatRuntimeOwnerUserId: string | null;
  },
  body: {
    baseURL?: string | null;
    capabilities?: readonly string[];
    chatRuntimeOwnerUserId?: string | null;
  },
  userId: string,
): void {
  const owner = body.chatRuntimeOwnerUserId;
  if (owner !== undefined && owner !== existing.chatRuntimeOwnerUserId) {
    if (owner === null) {
      throw forbidden("Only platform admins remove a Coworker's runtime owner");
    }
    if (owner !== userId) {
      throw forbidden("You can only make yourself the runtime owner");
    }
    if (existing.chatRuntimeOwnerUserId != null) {
      throw forbidden("This Coworker already has another runtime owner");
    }
  }
  if (owner != null && owner !== existing.chatRuntimeOwnerUserId) {
    if (existing.baseURL || !isChatOnly(existing.capabilities)) {
      throw forbidden(CHAT_ONLY_MESSAGE);
    }
  }
  const pull = (owner ?? existing.chatRuntimeOwnerUserId) != null;
  if (!pull) return;
  // Only what this request changes: an admin may have widened it before.
  if (body.baseURL) throw forbidden(CHAT_ONLY_MESSAGE);
  if (body.capabilities !== undefined && !isChatOnly(body.capabilities)) {
    throw forbidden(CHAT_ONLY_MESSAGE);
  }
}
