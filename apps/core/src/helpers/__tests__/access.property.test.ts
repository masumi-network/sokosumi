import { MemberRole, TaskStatus, TaskVisibility } from "@sokosumi/database";
import * as fc from "fast-check";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it, vi } from "vitest";

import { buildTaskWriteAccessWhere } from "@/helpers/access-control";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { requirePreprodAccessOperator } from "@/helpers/preprod-access";
import { requireSocialPostActor } from "@/helpers/social-post-access";
import {
  authorizeSokoBotTurnAction,
  canManageSokoBot,
} from "@/helpers/soko-bot-management";
import {
  buildHumanJobParentVisibilityWhere,
  buildSokoBotReaderTaskWhere,
  isPrivateTaskVisibleToHuman,
  sokoBotTurnReader,
} from "@/helpers/task-visibility";
import { buildCoworkerTaskListAccessFilter } from "@/helpers/vendor-grants";
import type { DbClient } from "@/lib/db/prisma";
import {
  type AuthenticationContext,
  requireAdminAuthContext,
  requireFirstPartyUserAuthContext,
  requireInteractiveAdminAuthContext,
  requireInteractiveUserAuthContext,
  requireOwnerUserContext,
  requirePersonApproval,
  requireUserAuthContext,
} from "@/middleware/auth";
import { resolveOrganizationProductSeatUser } from "@/middleware/organization-product-seat";
import {
  getRequiredThirdPartyCoworkerScope,
  isThirdPartyCoworkerRouteAllowed,
} from "@/middleware/third-party-coworker-route-policy";
import { cmoLockedProjectId } from "@/routes/v1/projects/cmo-project-lock";
import { requireAccessToTargetUserData } from "@/routes/v1/users/user-path-access";
import {
  canSeePerson,
  companyAccess,
  companyRoleOf,
} from "@/services/company.service";
import { mayApproveMarketingStrategy } from "@/services/marketing-strategy.service";
import {
  canWriteTaskSchedule,
  type TaskScheduleReader,
  taskScheduleVisibilityWhere,
} from "@/services/task-schedule-read.service";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));

// Fixed, so a run on an unrelated change cannot fail on a new input. Await
// every `fc.assert`: it reports a failure through its promise.
fc.configureGlobal({ seed: 20261231 });

/** Whether a guard lets the caller pass; anything but its 403 is a failure. */
async function passes(guard: () => unknown): Promise<boolean> {
  try {
    return (await guard()) !== false;
  } catch (error) {
    if (error instanceof HTTPException && error.status === 403) return false;
    throw error;
  }
}

/**
 * The part of a Prisma filter these rules use. A missing column or an
 * undefined value throws: Prisma would drop that condition and widen the read.
 */
function matches(row: object, where: object): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === "OR")
      return expected.some((branch: object) => matches(row, branch));
    if (key === "AND")
      return expected.every((branch: object) => matches(row, branch));
    const actual = (row as Record<string, unknown>)[key];
    if (actual === undefined || expected === undefined)
      throw new Error(`No value for ${key}`);
    if (expected === null || typeof expected !== "object")
      return actual === expected;
    if (actual === null) return false;
    if ("not" in expected) return actual !== expected.not;
    if ("some" in expected)
      return (actual as object[]).some((item) => matches(item, expected.some));
    return matches(actual as object, "is" in expected ? expected.is : expected);
  });
}

// Few ids, so that callers and rows often share one.
const userId = fc.constantFrom("user-1", "user-2", "user-3");
const organizationId = fc.constantFrom("org-1", "org-2");
const workspaceId = fc.constantFrom("workspace-1", "workspace-2");
const projectId = fc.constantFrom("project-1", "project-2");
const nullable = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: null });

/** Every Coworker with its vendor: the first two are one vendor family. */
const VENDORS = {
  "coworker-1": "vendor-1",
  "coworker-2": "vendor-1",
  "coworker-3": "vendor-2",
};
const coworker = fc
  .constantFrom(...(Object.keys(VENDORS) as (keyof typeof VENDORS)[]))
  .map((coworkerId) => ({ coworkerId, vendorId: VENDORS[coworkerId] }));

const organizationRole = fc.oneof(
  fc.constantFrom(...Object.values(MemberRole)),
  fc.constantFrom("", "OWNER", "guest"),
);
/** `User.role`: a comma-separated list. */
const platformRole = fc
  .array(fc.constantFrom("user", "admin", " Admin", "administrator", ""), {
    maxLength: 3,
  })
  .map((roles) => ({
    role: roles.join(","),
    isAdmin: roles.some((role) => role.trim().toLowerCase() === "admin"),
  }));

const person = fc
  .record({
    userId,
    organizationId: nullable(organizationId),
    platformRole,
    authenticationMethod: fc.constantFrom(
      undefined,
      "session" as const,
      "api_key" as const,
      "oauth" as const,
    ),
    firstPartyClient: fc.boolean(),
    impersonatedBy: fc.constantFrom(undefined, "user-9"),
  })
  .map(({ platformRole: { role, isAdmin }, ...caller }) => ({
    auth: { actor: "user" as const, role, ...caller },
    isAdmin,
  }));

const agentAuth: fc.Arbitrary<AuthenticationContext> = fc.oneof(
  fc
    .record({
      identity: coworker,
      context: fc.option(
        fc.record({ userId, organizationId: nullable(organizationId) }),
        { nil: undefined },
      ),
    })
    .map(({ identity, context }) => ({
      actor: "coworker" as const,
      ...identity,
      context,
    })),
  fc.record({
    actor: fc.constant("sokoBot" as const),
    scope: fc.constant("personal" as const),
    sokoBotId: fc.constant("bot-1"),
    workspaceId,
    userId,
    organizationId: nullable(organizationId),
  }),
  fc.record({
    actor: fc.constant("sokoBot" as const),
    scope: fc.constantFrom("project" as const, "workspace" as const),
    sokoBotId: fc.constant("bot-1"),
    workspaceId,
    userId: fc.constant(null),
    organizationId,
    projectId: nullable(projectId),
  }),
);
const caller = fc.oneof(
  person,
  agentAuth.map((auth) => ({ auth, isAdmin: false })),
);

describe("a caller's credential", () => {
  it("passes an admin guard only for a person with the admin role", async () => {
    await fc.assert(
      fc.asyncProperty(caller, async ({ auth, isAdmin }) => {
        expect(await passes(() => requireAdminAuthContext(auth))).toBe(isAdmin);
      }),
    );
  });

  it("passes no stricter guard that a weaker one refuses", async () => {
    const chains = [
      [
        requirePreprodAccessOperator,
        requireInteractiveAdminAuthContext,
        requireAdminAuthContext,
        requireUserAuthContext,
        requireOwnerUserContext,
      ],
      [
        requireInteractiveAdminAuthContext,
        requireInteractiveUserAuthContext,
        requireFirstPartyUserAuthContext,
        requireUserAuthContext,
      ],
    ];
    await fc.assert(
      fc.asyncProperty(
        caller,
        fc.constantFrom(...chains),
        async ({ auth }, chain) => {
          const passed = await Promise.all(
            chain.map((guard) => passes(() => guard(auth))),
          );
          // Once one guard passes, every weaker one after it passes too.
          expect(passed).toEqual(passed.toSorted((a, b) => +a - +b));
        },
      ),
    );
  });

  it("approves, publishes and sends only from a person's browser session", async () => {
    await fc.assert(
      fc.asyncProperty(caller, async ({ auth }) => {
        const session =
          auth.actor === "user" && auth.authenticationMethod === "session";
        expect(
          await passes(() => requirePersonApproval(auth, "/projects")),
        ).toBe(session);
        if (auth.actor === "user") {
          expect(await requireSocialPostActor(auth)).toEqual({
            userId: auth.userId,
            agent: !session,
          });
        }
      }),
    );
  });

  it("reaches another person's data only from an admin's browser session", async () => {
    await fc.assert(
      fc.asyncProperty(caller, userId, async ({ auth, isAdmin }, target) => {
        const actsFor =
          auth.actor === "coworker" ? auth.context?.userId : auth.userId;
        expect(
          await passes(() => requireAccessToTargetUserData(auth, target)),
        ).toBe(
          actsFor === target ||
            (isAdmin &&
              auth.actor === "user" &&
              auth.authenticationMethod === "session"),
        );
      }),
    );
  });

  it("is held to a Seat for every person and personal bot in an organization", async () => {
    await fc.assert(
      fc.property(caller, ({ auth }) => {
        const actsAsMember =
          auth.actor === "user" ||
          (auth.actor === "sokoBot" && auth.scope === "personal");
        expect(resolveOrganizationProductSeatUser(auth)).toEqual(
          actsAsMember && auth.organizationId
            ? { organizationId: auth.organizationId, userId: auth.userId }
            : null,
        );
      }),
    );
  });
});

describe("an organization role", () => {
  /** A database that holds these members and answers only for them. */
  function clientWith(
    members: { userId: string; workspaceId: string; role: string }[],
  ) {
    return {
      member: {
        findFirst: async ({ where }: { where: object }) =>
          members.find((member) =>
            matches(
              {
                userId: member.userId,
                organization: { workspace: { id: member.workspaceId } },
              },
              where,
            ),
          ) ?? null,
      },
    } as unknown as DbClient;
  }
  const members = fc.uniqueArray(
    fc.record({ userId, workspaceId, role: organizationRole }),
    {
      maxLength: 6,
      selector: (member) => `${member.userId} ${member.workspaceId}`,
    },
  );
  const roleOf = (
    rows: { userId: string; workspaceId: string; role: string }[],
    user: string,
    workspace: string,
  ) =>
    rows.find((row) => row.userId === user && row.workspaceId === workspace)
      ?.role;

  it("elevates owners and admins and nobody else", async () => {
    await fc.assert(
      fc.property(fc.oneof(organizationRole, fc.string()), (role) => {
        expect(isOrganizationOwnerOrAdmin(role)).toBe(
          role === "owner" || role === "admin",
        );
      }),
    );
  });

  it("opens Company records by rank, with compensation for the owner alone", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(organizationRole, fc.string()),
        userId,
        nullable(userId),
        (role, viewer, personUserId) => {
          const access = companyAccess(companyRoleOf(role));
          expect(access.manage).toBe(isOrganizationOwnerOrAdmin(role));
          expect(access.compensation).toBe(role === "owner");
          expect(
            canSeePerson(
              { manage: access.manage, userId: viewer },
              { userId: personUserId },
            ),
          ).toBe(access.manage || viewer === personUserId);
        },
      ),
    );
  });

  it("manages a shared Soko Bot of its own organization, and never a personal one", async () => {
    await fc.assert(
      fc.asyncProperty(
        members,
        userId,
        fc.record({ userId: nullable(userId), workspaceId }),
        async (rows, viewer, bot) => {
          const role = roleOf(rows, viewer, bot.workspaceId);
          expect(await canManageSokoBot(viewer, bot, clientWith(rows))).toBe(
            bot.userId === null
              ? role === "owner" || role === "admin"
              : bot.userId === viewer,
          );
        },
      ),
    );
  });

  it("lets a member act on their own chat turn of a shared bot, and a non-member on none", async () => {
    await fc.assert(
      fc.asyncProperty(
        members,
        userId,
        workspaceId,
        fc.record({
          requestedByUserId: nullable(userId),
          source: fc.constantFrom("CHAT" as const, "SCHEDULE" as const),
          chainDepth: fc.integer({ min: 0, max: 2 }),
        }),
        async (rows, viewer, workspace, turn) => {
          const role = roleOf(rows, viewer, workspace);
          const asked =
            turn.source === "CHAT" &&
            turn.chainDepth === 0 &&
            turn.requestedByUserId === viewer;
          expect(
            await passes(() =>
              authorizeSokoBotTurnAction(
                viewer,
                turn,
                { userId: null, workspaceId: workspace },
                clientWith(rows),
              ),
            ),
          ).toBe(
            role !== undefined &&
              (role === "owner" || role === "admin" || asked),
          );
        },
      ),
      { numRuns: 1000 },
    );
  });

  it("approves a Marketing strategy for the workspace's own owner or admin", async () => {
    await fc.assert(
      fc.asyncProperty(
        members,
        userId,
        workspaceId,
        fc.oneof(
          fc.record({ userId, organizationId: fc.constant(null) }),
          fc.record({ userId: fc.constant(null), organizationId }),
        ),
        async (rows, viewer, id, owner) => {
          const role = roleOf(rows, viewer, id);
          expect(
            await mayApproveMarketingStrategy(
              viewer,
              { id, ...owner },
              clientWith(rows) as never,
            ),
          ).toBe(
            owner.organizationId === null
              ? owner.userId === viewer
              : role === "owner" || role === "admin",
          );
        },
      ),
    );
  });
});

/** A Task or Task Schedule with the columns the access rules read. */
const work = fc
  .record({
    visibility: fc.constantFrom(...Object.values(TaskVisibility)),
    status: fc.constantFrom(...Object.values(TaskStatus)),
    ownerId: nullable(userId),
    creatorCoworkerId: nullable(coworker.map((c) => c.coworkerId)),
    assigned: nullable(coworker),
    workspaceId,
    projectId: nullable(projectId),
    workspace: fc.oneof(
      fc.record({ userId, organization: fc.constant(null) }),
      fc.record({
        userId: fc.constant(null),
        organization: fc.record({
          members: fc
            .uniqueArray(userId)
            .map((ids) => ids.map((id) => ({ userId: id }))),
        }),
      }),
    ),
  })
  .map(({ assigned, ...row }) => ({
    ...row,
    assigneeId: assigned?.coworkerId ?? null,
    assignee: assigned && { vendorId: assigned.vendorId },
  }));
const asPrivate = <T extends object>(row: T) => ({
  ...row,
  visibility: TaskVisibility.PRIVATE,
});

describe("a Task", () => {
  it("is changed only by its owner or a member of its organization, and a private one by its owner", async () => {
    await fc.assert(
      fc.property(work, userId, (task, viewer) => {
        const inOrganization =
          task.workspace.organization?.members.some(
            (member) => member.userId === viewer,
          ) ?? false;
        const belongs = inOrganization || task.workspace.userId === viewer;
        expect(matches(task, buildTaskWriteAccessWhere(viewer))).toBe(
          belongs &&
            (task.ownerId === viewer ||
              (inOrganization && task.visibility === TaskVisibility.PUBLIC)),
        );
      }),
    );
  });

  it("that is private is read by its owner, and hides its Jobs from everyone else", async () => {
    await fc.assert(
      fc.property(work, nullable(userId), (task, viewer) => {
        const visible =
          task.visibility === TaskVisibility.PUBLIC ||
          (viewer !== null && task.ownerId === viewer);
        expect(isPrivateTaskVisibleToHuman(task, viewer)).toBe(visible);
        if (viewer !== null) {
          const where = buildHumanJobParentVisibilityWhere(viewer);
          expect(matches({ taskId: "task-1", task }, where)).toBe(visible);
          expect(matches({ taskId: null, task: null }, where)).toBe(true);
        }
      }),
    );
  });

  it("is read by a shared Soko Bot only when public and in its scope, whoever asks", async () => {
    await fc.assert(
      fc.property(
        work,
        nullable(userId),
        fc.constantFrom("OWNER", "TEAMMATE", "ASSISTANT", undefined),
        fc.record({ workspaceId, projectId: nullable(projectId) }),
        (task, asker, audience, scope) => {
          const reader = sokoBotTurnReader(asker, audience, {
            sokoBotId: "bot-1",
            ...scope,
          });
          expect(matches(task, buildSokoBotReaderTaskWhere(reader))).toBe(
            task.visibility === TaskVisibility.PUBLIC &&
              task.workspaceId === scope.workspaceId &&
              (scope.projectId === null || task.projectId === scope.projectId),
          );
        },
      ),
    );
  });

  it("that is private is read by a personal Soko Bot only when its owner asks", async () => {
    await fc.assert(
      fc.property(
        work,
        userId,
        fc.constantFrom("OWNER", "TEAMMATE", "ASSISTANT", undefined),
        (task, owner, audience) => {
          const reader = sokoBotTurnReader(owner, audience, null);
          expect(matches(task, buildSokoBotReaderTaskWhere(reader))).toBe(
            task.visibility === TaskVisibility.PUBLIC ||
              (audience === "OWNER" && task.ownerId === owner),
          );
        },
      ),
    );
  });

  it("is never opened to a Coworker by making it private, a draft, or by losing a grant or the vendor family", async () => {
    await fc.assert(
      fc.property(
        work,
        coworker,
        fc.boolean(),
        fc.boolean(),
        (task, reader, hasWorkspaceGrant, allowVendorSiblings) => {
          const reads = (row: typeof task, access = {}) =>
            matches(
              row,
              buildCoworkerTaskListAccessFilter({
                ...reader,
                hasWorkspaceGrant,
                allowVendorSiblings,
                ...access,
              }),
            );
          expect(reads({ ...task, status: TaskStatus.DRAFT })).toBe(false);
          if (reads(task)) return;
          expect(reads(asPrivate(task))).toBe(false);
          expect(reads(task, { hasWorkspaceGrant: false })).toBe(false);
          expect(reads(task, { allowVendorSiblings: false })).toBe(false);
        },
      ),
    );
  });

  it("that is private stays with its assignee's vendor family, with or without a grant", async () => {
    await fc.assert(
      fc.property(
        work.map(asPrivate),
        coworker,
        fc.boolean(),
        fc.boolean(),
        (task, reader, hasWorkspaceGrant, allowVendorSiblings) => {
          expect(
            matches(
              task,
              buildCoworkerTaskListAccessFilter({
                ...reader,
                hasWorkspaceGrant,
                allowVendorSiblings,
              }),
            ),
          ).toBe(
            task.status !== TaskStatus.DRAFT &&
              (task.assigneeId === reader.coworkerId ||
                (allowVendorSiblings &&
                  task.assignee?.vendorId === reader.vendorId)),
          );
        },
      ),
    );
  });

  it.todo("lists its Jobs to a Coworker");
});

describe("a Task Schedule", () => {
  const coworkerReader = fc
    .record({ identity: coworker, userId, allowVendorSiblings: fc.boolean() })
    .map(({ identity, ...rest }) => ({
      kind: "coworker" as const,
      ...identity,
      ...rest,
    }));
  const reader: fc.Arbitrary<TaskScheduleReader> = fc.oneof(
    fc.record({ kind: fc.constant("user" as const), userId }),
    coworkerReader,
  );
  const reads = (
    by: TaskScheduleReader,
    schedule: typeof work extends fc.Arbitrary<infer Row> ? Row : never,
  ) => matches(schedule, taskScheduleVisibilityWhere(by));

  it("that is private is seen and changed only by its owner and a Coworker acting for them", async () => {
    await fc.assert(
      fc.property(work.map(asPrivate), reader, (schedule, by) => {
        if (by.userId !== schedule.ownerId) {
          expect(reads(by, schedule)).toBe(false);
          expect(canWriteTaskSchedule(by, schedule)).toBe(false);
        } else if (by.kind === "user") {
          expect(reads(by, schedule)).toBe(true);
          expect(canWriteTaskSchedule(by, schedule)).toBe(true);
        }
      }),
    );
  });

  it("is changed by every member who sees it, and by nobody who does not", async () => {
    await fc.assert(
      fc.property(work, reader, (schedule, by) => {
        const canWrite = canWriteTaskSchedule(by, schedule);
        if (by.kind === "user") expect(canWrite).toBe(reads(by, schedule));
        else if (canWrite) expect(reads(by, schedule)).toBe(true);
      }),
    );
  });

  it("gives a Coworker no more than the member it acts for", async () => {
    await fc.assert(
      fc.property(work, coworkerReader, (schedule, by) => {
        const member = { kind: "user" as const, userId: by.userId };
        if (!reads(member, schedule)) expect(reads(by, schedule)).toBe(false);
        if (canWriteTaskSchedule(by, schedule)) {
          expect(canWriteTaskSchedule(member, schedule)).toBe(true);
          expect(
            schedule.creatorCoworkerId === by.coworkerId ||
              schedule.assigneeId === by.coworkerId ||
              (by.allowVendorSiblings &&
                schedule.assignee?.vendorId === by.vendorId),
          ).toBe(true);
        }
      }),
    );
  });

  it("is never opened by making it private or by losing the vendor family", async () => {
    await fc.assert(
      fc.property(work, reader, (schedule, by) => {
        const alone =
          by.kind === "coworker" ? { ...by, allowVendorSiblings: false } : by;
        if (!reads(by, schedule)) {
          expect(reads(by, asPrivate(schedule))).toBe(false);
          expect(reads(alone, schedule)).toBe(false);
        }
        if (!canWriteTaskSchedule(by, schedule)) {
          expect(canWriteTaskSchedule(by, asPrivate(schedule))).toBe(false);
          expect(canWriteTaskSchedule(alone, schedule)).toBe(false);
        }
      }),
    );
  });
});

const method = fc.constantFrom("GET", "POST", "PUT", "PATCH", "DELETE");
/** A path after the resource's id, from parts that have a rule and some that do not. */
const pathRest = fc
  .array(
    fc.constantFrom(
      ...["star", "hide", "tasks", "newsletter", "issues", "preview"],
      ...["social-posts", "social-connections", "statistics", "refresh"],
      ...["projects", "schedules", "files", "close", "post-1"],
    ),
    { maxLength: 4 },
  )
  .map((parts) => parts.map((part) => `/${part}`).join(""));

describe("a CMO Project", () => {
  it("is locked for every write but Pin, Hide, Task links and the POSTs that only read", async () => {
    await fc.assert(
      fc.property(method, projectId, pathRest, (verb, id, rest) => {
        const locked = cmoLockedProjectId(verb, `/v1/projects/${id}${rest}`);
        const open =
          ["/star", "/hide", "/tasks", "/newsletter/issues/preview"].includes(
            rest,
          ) ||
          /^\/tasks\/[^/]+$/.test(rest) ||
          /^\/social-(posts|connections)\/[^/]+\/statistics\/refresh$/.test(
            rest,
          );
        expect(locked).toBe(verb === "GET" || open ? null : id);
      }),
      { numRuns: 1000 },
    );
  });
});

describe("a third-party Coworker", () => {
  /** Routes that only a granted scope may open. */
  const scoped = fc.oneof(
    fc.record({
      group: fc.constantFrom("projects" as const, "drive" as const),
      rest: pathRest,
    }),
    fc.record({
      group: fc.constant("tasks" as const),
      rest: pathRest.map((rest) => `/schedules${rest}`),
    }),
  );

  it("never reaches schedules, Projects or files without a scope, nor writes with a read scope", async () => {
    await fc.assert(
      fc.property(scoped, method, ({ group, rest }, verb) => {
        const path = `/v1/${group}${rest}`;
        expect(isThirdPartyCoworkerRouteAllowed(group, verb, path)).toBe(false);
        if (verb !== "GET") {
          expect(
            getRequiredThirdPartyCoworkerScope(group, verb, path),
          ).not.toBe("workspace.data.read");
        }
      }),
      { numRuns: 1000 },
    );
  });

  it("reaches nothing in a route group without a policy", async () => {
    await fc.assert(
      fc.property(method, pathRest, (verb, path) => {
        expect(isThirdPartyCoworkerRouteAllowed(undefined, verb, path)).toBe(
          false,
        );
        expect(
          getRequiredThirdPartyCoworkerScope(undefined, verb, path),
        ).toBeNull();
      }),
    );
  });
});
