import { CoworkerWorkspaceAccessStatus, Prisma } from "@sokosumi/database";

import { RETIRED_RUNTIME_COWORKER_METADATA } from "@/helpers/coworker";
import { forbidden } from "@/helpers/error";
import { buildAccessibleCoworkerMembershipOr } from "@/helpers/vendor-membership";
import {
  type AuthenticationContext,
  hasAdminRole,
  isCoworkerAuthContext,
  isPersonalSokoBotAuthContext,
  isUserAuthContext,
} from "@/middleware/auth";

/**
 * Self-service Coworkers: anyone who administers a Vendor may create a private,
 * chat-only Coworker with no provider URL that only their own local runtime
 * (`sokosumi runtime serve`) answers. Platform admins set everything else.
 * These checks keep a non-admin's Coworker inside that shape, at creation and
 * on every later PATCH, so it cannot be upgraded to a provider or Task
 * Coworker. Account deletion retires it with its owner (`user-deletion-tasks`).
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
 * fields (priority, runtime owner) are refused by the caller. Once a Coworker
 * has a runtime owner, only an admin may set a provider URL or change its
 * capabilities away from chat only.
 */
export function requireSelfServicePatch(
  existing: { chatRuntimeOwnerUserId: string | null },
  body: { baseURL?: string | null; capabilities?: readonly string[] },
): void {
  if (existing.chatRuntimeOwnerUserId == null) return;
  // Only what this request changes: an admin may have widened it before.
  if (body.baseURL) throw forbidden(CHAT_ONLY_MESSAGE);
  if (body.capabilities !== undefined && !isChatOnly(body.capabilities)) {
    throw forbidden(CHAT_ONLY_MESSAGE);
  }
}

/**
 * Hides a Coworker answered by a person's own runtime from everyone but its
 * Vendor managers, platform admins and members of a Workspace with GRANTED
 * access. `null` means no filter (platform admin).
 */
export function buildRuntimeCoworkerVisibilityWhere(
  authContext: AuthenticationContext,
): Prisma.CoworkerWhereInput | null {
  if (isUserAuthContext(authContext) && hasAdminRole(authContext.role)) {
    return null;
  }
  const userId =
    isUserAuthContext(authContext) || isPersonalSokoBotAuthContext(authContext)
      ? authContext.userId
      : null;
  const visible: Prisma.CoworkerWhereInput[] = [
    {
      chatRuntimeOwnerUserId: null,
      // A self-service Coworker retired with its deleted owner stays private.
      OR: [
        { metadata: { equals: Prisma.DbNull } },
        { NOT: { metadata: { equals: RETIRED_RUNTIME_COWORKER_METADATA } } },
      ],
    },
  ];
  if (isCoworkerAuthContext(authContext)) {
    visible.push({ id: authContext.coworkerId });
  }
  if (userId) {
    visible.push(...buildAccessibleCoworkerMembershipOr(userId), {
      workspaceAccess: {
        some: {
          status: CoworkerWorkspaceAccessStatus.GRANTED,
          workspace: {
            OR: [
              { userId },
              { organization: { members: { some: { userId } } } },
            ],
          },
        },
      },
    });
  }
  return { OR: visible };
}
