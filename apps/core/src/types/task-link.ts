import { type Prisma, TaskStatus } from "@sokosumi/database";
import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import {
  buildHumanTaskVisibilityWhere,
  buildSokoBotOwnerTaskVisibilityWhere,
} from "@/helpers/task-visibility";
import { buildCoworkerSiblingTaskListFilter } from "@/helpers/vendor-siblings";
import {
  type AuthenticationContext,
  requirePersonalSokoBotAuthContext,
} from "@/middleware/auth";

export const taskLinkPeerTaskSelect = {
  id: true,
  name: true,
  status: true,
  archivedAt: true,
  number: true,
  project: {
    select: {
      identifier: true,
    },
  },
} as const;

const taskLinkPeerTaskInclude = {
  fromTask: {
    select: taskLinkPeerTaskSelect,
  },
  toTask: {
    select: taskLinkPeerTaskSelect,
  },
} as const;

export const taskLinksInclude = {
  linksFrom: {
    include: taskLinkPeerTaskInclude,
    orderBy: {
      createdAt: "asc",
    },
  },
  linksTo: {
    include: taskLinkPeerTaskInclude,
    orderBy: {
      createdAt: "asc",
    },
  },
} as const;

function buildVisiblePeerTaskWhere(
  authContext: AuthenticationContext,
  workspaceId?: string | null,
): Prisma.TaskWhereInput {
  switch (authContext.actor) {
    case "coworker": {
      if (authContext.context) {
        const base: Prisma.TaskWhereInput = workspaceId
          ? { workspaceId, archivedAt: null }
          : {
              ownerId: authContext.context.userId,
              archivedAt: null,
            };

        return {
          ...base,
          ...buildCoworkerSiblingTaskListFilter({
            coworkerId: authContext.coworkerId,
            vendorId: authContext.vendorId,
            allowVendorSiblings: !isRestrictedThirdPartyCoworker(authContext),
          }),
        };
      }

      // Match bare coworker task read: assignee (plus same-vendor sibling unless restricted third-party), non-DRAFT.
      return {
        archivedAt: null,
        ...buildCoworkerSiblingTaskListFilter({
          coworkerId: authContext.coworkerId,
          vendorId: authContext.vendorId,
          allowVendorSiblings: !isRestrictedThirdPartyCoworker(authContext),
        }),
      };
    }
    case "user": {
      if (workspaceId) {
        return {
          workspaceId,
          archivedAt: null,
          ...buildHumanTaskVisibilityWhere(authContext.userId),
        };
      }

      return {
        ownerId: authContext.userId,
      };
    }
    case "sokoBot": {
      return {
        workspaceId: workspaceId ?? authContext.workspaceId,
        assigneeSokoBotId: authContext.sokoBotId,
        status: { not: TaskStatus.DRAFT },
        archivedAt: null,
        AND: [
          buildSokoBotOwnerTaskVisibilityWhere(
            requirePersonalSokoBotAuthContext(authContext).userId,
          ),
        ],
      };
    }
    default: {
      const exhaustive: never = authContext;
      return exhaustive;
    }
  }
}

export function buildVisibleTaskLinksInclude(
  authContext: AuthenticationContext,
  workspaceId?: string | null,
) {
  const peerTaskWhere = buildVisiblePeerTaskWhere(authContext, workspaceId);

  return {
    linksFrom: {
      where: {
        toTask: {
          is: peerTaskWhere,
        },
      },
      include: taskLinkPeerTaskInclude,
      orderBy: {
        createdAt: "asc",
      },
    },
    linksTo: {
      where: {
        fromTask: {
          is: peerTaskWhere,
        },
      },
      include: taskLinkPeerTaskInclude,
      orderBy: {
        createdAt: "asc",
      },
    },
  } satisfies Pick<Prisma.TaskInclude, "linksFrom" | "linksTo">;
}

export type TaskLinkPeerTaskRow = Prisma.TaskGetPayload<{
  select: typeof taskLinkPeerTaskSelect;
}>;

export type TaskLinkRow = Prisma.TaskLinkGetPayload<Record<string, never>> & {
  fromTask?: TaskLinkPeerTaskRow | null;
  toTask?: TaskLinkPeerTaskRow | null;
};
