import { beforeEach, expect, it, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import { ga4TaskToolArguments } from "@/lib/seo/google-analytics-task-read";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  approvedCmoAccount,
  cmoMonitorApproval,
  readCmoAuditAccess,
  setCmoAuditAccess,
} from "./cmo-audit-access";
import type { Cuso } from "./cmo-cuso.service";
import { operationIdFor } from "./cmo-monitor-id";
import { resolveAuditSearchConsole } from "./seo-connections.service";

const state = vi.hoisted(() => ({
  website: "https://acme.io/",
  pageUrl: "https://acme.io/",
  owner: "owner",
  account: "original",
  host: "acme.io",
  connected: true,
  disabled: false,
  op: "",
  saved: null as unknown,
  whileChecking: undefined as (() => Promise<void>) | undefined,
}));
const cuso = {
  projectId: "project",
  workspaceId: "workspace",
  sokoBotId: "cuso",
  websiteUrl: "https://acme.io/",
} as Cuso;
const target = { projectId: "project", userId: "owner" };
const actor: SeoActor = {
  userId: "owner",
  workspaceId: "workspace",
  organizationId: "org",
  owner: { kind: "project", id: "project" },
};
vi.mock("@/lib/db/prisma", () => ({
  default: {
    workspace: { findFirst: async () => ({ organizationId: null }) },
    taskScheduleCreateOperation: {
      findUnique: async () => ({ operationId: state.op }),
    },
    projectSeoPage: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        where.id === "home" ? { url: state.pageUrl } : null,
    },
    projectSeoObservation: {
      findUnique: async () =>
        state.saved ? { artifactHash: JSON.stringify(state.saved) } : null,
      findFirst: async ({
        where,
      }: {
        where: { ownerId: string; projectId: string; visibility: string };
      }) =>
        where.ownerId === "owner" &&
        where.projectId === "project" &&
        where.visibility === "PRIVATE"
          ? { payload: state.saved }
          : null,
      upsert: async ({ create }: { create: { payload: unknown } }) => {
        state.saved = create.payload;
      },
    },
    seoConnection: {
      findUnique: async () =>
        state.disabled ? { status: "DISCONNECTED" } : null,
    },
    sokoBotIntegration: {
      findFirst: async ({
        where,
      }: {
        where: {
          provider: string;
          connectorUserId: string;
          sokoBotId: string;
          status: string;
          sokoBot: {
            workspaceId: string;
            projectId: string;
            project: { testCopyOfProjectId: string | null };
          };
        };
      }) =>
        state.connected &&
        where.connectorUserId === state.owner &&
        where.sokoBotId === "cuso" &&
        where.sokoBot.workspaceId === "workspace" &&
        where.sokoBot.projectId === "project" &&
        where.sokoBot.project.testCopyOfProjectId === null &&
        where.status === "ACTIVE"
          ? {
              id: where.provider,
              composioAccountId: state.account + where.provider,
              sokoBot: { project: { websiteUrl: state.website } },
            }
          : null,
    },
  },
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async (
    fn: (tx: typeof prisma) => Promise<unknown>,
  ) => fn(prisma),
}));
vi.mock("./cmo-cuso.service", () => ({
  requireCuso: async () => cuso,
  cmoRunnerUserId: async () => "owner",
  LIVE_CUSO_WHERE: {},
  CmoForbiddenError: Error,
  CmoConflictError: Error,
}));
vi.mock("./cmo-seo-research.service", () => ({
  pickProperty: (ids: string[]) => ids[0],
}));
vi.mock("./project-seo-statistics.service", () => ({
  propertyChoices: async (_account: unknown, provider: string) => ({
    properties: [
      { id: provider === "ga4" ? "properties/123" : "sc-domain:acme.io" },
    ],
  }),
  readNativeSeoTool: async () => ({
    rowCount: 1,
    metricHeaders: [{ name: "sessions" }],
    dimensionHeaders: [{ name: "hostName" }],
    rows: [
      {
        dimensionValues: [{ value: state.host }],
        metricValues: [{ value: "1" }],
      },
    ],
  }),
}));
vi.mock("./seo-audit-search-console", () => ({
  checkAuditSearchConsole: async (
    _actor: unknown,
    _pages: unknown,
    propertyId: string,
    connectionVersion: string,
  ) => {
    await state.whileChecking?.();
    return { propertyId, connectionVersion };
  },
}));
const release = () => cmoMonitorApproval(prisma, actor, "schedule", ["home"]);
beforeEach(() => {
  Object.assign(state, {
    op: operationIdFor("project", 0),
    saved: null,
    whileChecking: undefined,
    owner: "owner",
    host: "acme.io",
    website: "https://acme.io/",
    pageUrl: "https://acme.io/",
    connected: true,
    account: "original",
    disabled: false,
  });
});

it("keeps the first and later audits public until approved, and stops both providers on withdrawal", async () => {
  expect(await release()).toEqual({ searchConsoleAccess: null });
  expect(await setCmoAuditAccess(target, "both")).toBe("both");
  const first = await release();
  expect(first?.searchConsoleAccess?.propertyId).toBe("sc-domain:acme.io");
  expect(first?.analyticsAccess?.propertyId).toBe("properties/123");
  expect(await release()).toEqual(first);
  expect(
    await approvedCmoAccount(actor, "ga4", first!.analyticsAccess!),
  ).toMatchObject({ composioAccountId: "originalgoogle_analytics" });
  expect(
    await resolveAuditSearchConsole(actor, first!.searchConsoleAccess!),
  ).toMatchObject({
    composioAccountId: "originalgoogle_search_console",
  });
  await setCmoAuditAccess(target, "public");
  expect(
    await resolveAuditSearchConsole(actor, first!.searchConsoleAccess!),
  ).toBeNull();
  expect(await release()).toEqual({ searchConsoleAccess: null });
  expect(
    await approvedCmoAccount(
      actor,
      "search_console",
      first!.searchConsoleAccess!,
    ),
  ).toBeNull();
  expect(
    await approvedCmoAccount(actor, "ga4", first!.analyticsAccess!),
  ).toBeNull();
  await setCmoAuditAccess(target, "both");
  expect(
    await approvedCmoAccount(actor, "ga4", first!.analyticsAccess!),
  ).toBeNull();
});

it.each([
  { owner: "someone else" },
  { connected: false },
  { account: "replacement" },
  { website: "https://other.example/" },
  { disabled: true },
])("drops approvals after a change %o", async (change) => {
  await setCmoAuditAccess(target, "both");
  const first = await release();
  Object.assign(state, change);
  expect(await readCmoAuditAccess(cuso, "owner")).toBe("public");
  expect(await release()).toEqual({ searchConsoleAccess: null });
  expect(
    await approvedCmoAccount(
      actor,
      "search_console",
      first!.searchConsoleAccess!,
    ),
  ).toBeNull();
});

it("never inherits another project, member, property, manual monitor or page", async () => {
  await setCmoAuditAccess(target, "search_console");
  const first = await release();
  expect(first?.analyticsAccess).toBeUndefined();
  const proof = first!.searchConsoleAccess!;
  expect(
    await approvedCmoAccount(
      { ...actor, userId: "other" },
      "search_console",
      proof,
    ),
  ).toBeNull();
  expect(
    await approvedCmoAccount(
      { ...actor, owner: { kind: "project", id: "other" } },
      "search_console",
      proof,
    ),
  ).toBeNull();
  expect(
    await approvedCmoAccount(actor, "search_console", {
      ...proof,
      propertyId: "sc-domain:other.example",
    }),
  ).toBeNull();
  expect(
    await cmoMonitorApproval(prisma, actor, "schedule", ["other"]),
  ).toEqual({ searchConsoleAccess: null });
  state.op = "manual";
  expect(await release()).toBeUndefined();
});

it("recognizes the saved HTTP twin under a domain property without approving a different page", async () => {
  await setCmoAuditAccess(target, "search_console");
  state.pageUrl = "http://acme.io/";
  expect((await release())?.searchConsoleAccess?.cmo).toBe(true);
  state.pageUrl = "https://acme.io/other";
  expect(await release()).toEqual({ searchConsoleAccess: null });
});

it("keeps a withdrawal made while an older approval was being checked", async () => {
  await setCmoAuditAccess(target, "search_console");
  state.whileChecking = async () => {
    await setCmoAuditAccess(target, "public");
  };
  await expect(setCmoAuditAccess(target, "both")).rejects.toThrow(
    "approval changed",
  );
  expect(await release()).toEqual({ searchConsoleAccess: null });
});

it("does not grant Analytics for an unrelated host", async () => {
  state.host = "other.example";
  expect(await setCmoAuditAccess(target, "both")).toBe("search_console");
  expect((await release())?.analyticsAccess).toBeUndefined();
});
it("restricts CMO reports to the approved hostname as well as the approved path", () => {
  const report: Parameters<typeof ga4TaskToolArguments>[0] = {
    dateRanges: [{ startDate: "2026-10-25", endDate: "2026-10-28" }],
    dimensions: [],
    metrics: [{ name: "sessions" }],
    offset: 0,
    limit: 10,
    dimensionFilter: {
      filter: {
        fieldName: "pagePath",
        stringFilter: { matchType: "EXACT", value: "/" },
      },
    },
  };
  expect(
    ga4TaskToolArguments(report, "properties/123", ["https://acme.io/"]),
  ).toMatchObject({
    dimensionFilter: {
      andGroup: {
        expressions: [
          { filter: { fieldName: "pagePath" } },
          {
            filter: {
              fieldName: "hostName",
              stringFilter: { value: "acme.io", matchType: "EXACT" },
            },
          },
        ],
      },
    },
  });
});
