import { RedirectType, redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoreApiRequestError } from "@/lib/clients/core.request";

import type { SeoCommand } from "./types";

vi.mock("server-only", () => ({}));

const { revalidatePathMock, runNowMock, changeStateMock, requestAnalysisMock } =
  vi.hoisted(() => ({
    revalidatePathMock: vi.fn(),
    runNowMock: vi.fn(),
    requestAnalysisMock: vi.fn(),
    changeStateMock: vi.fn(),
  }));
const setArchivedMock = vi.hoisted(() => vi.fn());
const createAuditMock = vi.hoisted(() => vi.fn());
const createMonitorMock = vi.hoisted(() => vi.fn());
const continueCrawlMock = vi.hoisted(() => vi.fn());
const setReviewDismissedMock = vi.hoisted(() => vi.fn());
const setActionDismissedMock = vi.hoisted(() => vi.fn());
const authenticatedSessionId = vi.hoisted(() =>
  vi.fn<() => string | undefined>(),
);

vi.mock("next/navigation", { spy: true });
vi.mock("next/cache", () => ({ revalidatePath: revalidatePathMock }));

vi.mock("@/middleware/auth-middleware", () => ({
  withSession:
    (handler: (params: unknown) => Promise<unknown>) =>
    async (params: object) =>
      await handler({
        ...params,
        session: {
          user: { id: "reader" },
          session: {
            id: authenticatedSessionId(),
            activeOrganizationId: "team",
          },
        },
      }),
}));

vi.mock("@/lib/services/task-schedule.service", () => ({
  taskScheduleService: {
    runNow: runNowMock,
    changeScheduleState: changeStateMock,
  },
}));

vi.mock("@/lib/services/seo.service", () => ({
  seoServiceNoRedirect: {
    requestAnalysis: requestAnalysisMock,
    createMonitor: createMonitorMock,
    continueCrawl: continueCrawlMock,
    setActionDismissed: setActionDismissedMock,
    setReviewDismissed: setReviewDismissedMock,
    setAuditArchived: setArchivedMock,
    createAudit: createAuditMock,
  },
}));

import { seoTestWorkspace } from "@/app/seo/components/seo-test-fixture";
import { mutateSeo } from "./action";
import { createSeoAuditAction } from "./create-audit";
import { setSeoAuditArchivedAction } from "./set-audit-archived";

const OWNER = {
  kind: "audit",
  id: "01960001-0001-7001-8001-000000000001",
} as const;
const PROJECT_ID = "01960001-0001-7001-8001-000000000002";
const MONITOR_ID = "01960001-0001-7001-8001-000000000042";
const CURRENT_SESSION_ID = "current-session";

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedSessionId.mockReturnValue(CURRENT_SESSION_ID);
});

it("sends a dismissal and a restore for one action of one check to Core, with its refusal status", async () => {
  const observationId = "01960001-0001-7001-8001-000000000003";
  setActionDismissedMock.mockResolvedValueOnce(undefined);
  const dismissed = await mutate({
    kind: "set_action_dismissed",
    observationId,
    actionId: "action-1",
    dismissed: true,
  });
  expect(dismissed).toEqual({ ok: true, value: null });
  expect(setActionDismissedMock).toHaveBeenLastCalledWith(OWNER, {
    observationId,
    actionId: "action-1",
    dismissed: true,
  });
  await mutate({
    kind: "set_action_dismissed",
    observationId,
    actionId: "action-1",
    dismissed: false,
  });
  expect(setActionDismissedMock).toHaveBeenLastCalledWith(OWNER, {
    observationId,
    actionId: "action-1",
    dismissed: false,
  });
  setActionDismissedMock.mockRejectedValueOnce(
    new CoreApiRequestError("The action is gone", { status: 409 }),
  );
  const refused = await mutate({
    kind: "set_action_dismissed",
    observationId,
    actionId: "action-1",
    dismissed: true,
  });
  expect(refused).toMatchObject({ ok: false, error: { status: 409 } });
});

it("preserves a stale finding refusal on restore and passes the selected audit view to Core", async () => {
  const body = {
    kind: "finding" as const,
    observationId: "01960001-0001-7001-8001-000000000003",
    targetId: "0:SD-06:mobile",
    view: { pageId: "01960001-0001-7001-8001-000000000005" },
    dismissed: false,
  };
  setReviewDismissedMock.mockRejectedValueOnce(
    new CoreApiRequestError("SEO review evidence not found", { status: 404 }),
  );
  const refused = await mutate({ kind: "set_review_dismissed", body });
  expect(setReviewDismissedMock).toHaveBeenCalledWith(OWNER, body);
  expect(refused).toMatchObject({ ok: false, error: { status: 404 } });
});

it("preserves the Core refusal so the confirmation can explain how to resolve it", async () => {
  setArchivedMock.mockRejectedValueOnce(
    new CoreApiRequestError("End the schedule first", {
      status: 409,
      kind: "seo_audit_resumable_monitor",
    }),
  );
  expect(
    await setSeoAuditArchivedAction({
      auditId: OWNER.id,
      projectId: null,
      archived: true,
    }),
  ).toMatchObject({
    ok: false,
    error: { status: 409, kind: "seo_audit_resumable_monitor" },
  });
});

it("rejects invalid audit IDs before making an archive request", async () => {
  setArchivedMock.mockClear();
  expect(
    await setSeoAuditArchivedAction({
      auditId: "../another-resource",
      projectId: null,
      archived: true,
    }),
  ).toMatchObject({ ok: false });
  expect(setArchivedMock).not.toHaveBeenCalled();
});

it.each([
  { archived: true, projectId: null, href: "/seo" },
  {
    archived: true,
    projectId: PROJECT_ID,
    href: `/seo?projectId=${PROJECT_ID}`,
  },
  {
    archived: false,
    projectId: PROJECT_ID,
    href: `/seo?projectId=${PROJECT_ID}&auditId=${OWNER.id}`,
  },
])(
  "refreshes the report and task views and returns to $href",
  async ({ archived, projectId, href }) => {
    setArchivedMock.mockResolvedValueOnce(undefined);
    await expect(
      setSeoAuditArchivedAction({ auditId: OWNER.id, projectId, archived }),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(setArchivedMock).toHaveBeenCalledExactlyOnceWith(OWNER.id, archived);
    expect(revalidatePathMock).toHaveBeenCalledWith("/seo");
    expect(revalidatePathMock).toHaveBeenCalledWith("/tasks");
    expect(revalidatePathMock).toHaveBeenCalledWith("/tasks/[taskId]", "page");
    expect(redirect).toHaveBeenCalledExactlyOnceWith(
      href,
      RedirectType.replace,
    );
  },
);

function mutate(command: unknown) {
  return mutateSeo({ owner: OWNER, command: command as SeoCommand });
}

it("keeps a stale goal revision distinguishable from a network failure", async () => {
  requestAnalysisMock.mockRejectedValueOnce(
    new CoreApiRequestError("The brief changed", { status: 409 }),
  );
  const result = await mutateSeo({
    owner: OWNER,
    command: {
      kind: "request_analysis",
      body: {
        setupGoal: { pageId: MONITOR_ID, expectedRevision: 1, action: "buy" },
      },
    } as SeoCommand,
    briefViewer: {
      userId: "reader",
      organizationId: "team",
      sessionId: CURRENT_SESSION_ID,
    },
  });
  expect(result).toMatchObject({ ok: false, error: { status: 409 } });
  expect(requestAnalysisMock).toHaveBeenCalledTimes(1);
});

describe("mutateSeo monitor commands", () => {
  it("sends a valid monitor command to Core", async () => {
    runNowMock.mockResolvedValue({});

    const result = await mutateSeo({
      owner: OWNER,
      command: {
        kind: "monitor_run_now",
        monitorId: MONITOR_ID,
        expectedRevision: 3,
      },
      briefViewer: {
        userId: "reader",
        organizationId: "team",
        sessionId: CURRENT_SESSION_ID,
      },
    });

    expect(result).toEqual({ ok: true, value: null });
    expect(runNowMock).toHaveBeenCalledWith(MONITOR_ID, {
      expectedRevision: 3,
    });
  });

  it.each([
    ["an id that is not a UUID", { monitorId: "../task-schedules" }],
    ["an unknown state action", { action: "delete" }],
    ["an extra field", { ownerId: MONITOR_ID }],
  ])("refuses %s before it reaches Core", async (_, change) => {
    const result = await mutate({
      kind: "monitor_state",
      monitorId: MONITOR_ID,
      action: "pause",
      ...change,
    });

    expect(result).toMatchObject({ ok: false });
    expect(changeStateMock).not.toHaveBeenCalled();
  });
});

it.each([
  { sharedBrief: { revision: 2, pageIds: [MONITOR_ID] } },
  { setupGoal: { pageId: MONITOR_ID, expectedRevision: 0, action: "buy" } },
])(
  "refuses private goal changes and sharing after an account switch",
  async (body) => {
    const command = {
      kind: "request_analysis",
      body,
    } as SeoCommand;
    const result = await mutateSeo({
      owner: OWNER,
      command,
      briefViewer: {
        userId: "reader",
        organizationId: "another team",
        sessionId: CURRENT_SESSION_ID,
      },
    });
    expect(result).toMatchObject({ ok: false, error: { status: 409 } });
    expect(requestAnalysisMock).not.toHaveBeenCalled();
  },
);

it("accepts an older share-only confirmation from the same user and organization", async () => {
  const body = { sharedBrief: { revision: 2, pageIds: [MONITOR_ID] } };
  const result = await mutateSeo({
    owner: OWNER,
    command: { kind: "request_analysis", body } as SeoCommand,
    briefViewer: { userId: "reader", organizationId: "team" },
  });
  expect(result).toEqual({ ok: true, value: null });
  expect(requestAnalysisMock).toHaveBeenCalledWith(OWNER, body);
});

it.each([
  ["the user signed in again", "previous-session", CURRENT_SESSION_ID],
  ["the review omitted its session", undefined, CURRENT_SESSION_ID],
  ["neither side identifies the session", undefined, undefined],
] as const)(
  "refuses a private setup goal before calling Core when %s",
  async (_, reviewId, currentId) => {
    authenticatedSessionId.mockReturnValueOnce(currentId);
    const result = await mutateSeo({
      owner: OWNER,
      command: {
        kind: "request_analysis",
        body: {
          setupGoal: { pageId: MONITOR_ID, expectedRevision: 0, action: "buy" },
        },
      } as SeoCommand,
      briefViewer: {
        userId: "reader",
        organizationId: "team",
        sessionId: reviewId,
      },
    });
    expect(result).toMatchObject({
      ok: false,
      error: { status: 409, kind: "seo_viewer_changed" },
    });
    expect(requestAnalysisMock).not.toHaveBeenCalled();
  },
);

it("adds the full-audit price terms on the server, never from the browser", async () => {
  const price = {
    kind: "estimate",
    version: 1,
    minimumCredits: 750,
  } as const;
  const viewer = {
    userId: "reader",
    organizationId: "team",
    sessionId: CURRENT_SESSION_ID,
  };
  // A browser that sends its own terms still gets the server's.
  const browserPrice: typeof price = Object.assign({}, price, {
    markupPercent: 0,
  });
  await mutateSeo({
    owner: OWNER,
    command: {
      kind: "request_analysis",
      body: { kind: "audit_full", fullAuditPrice: browserPrice },
    } as SeoCommand,
    briefViewer: viewer,
  });
  await mutateSeo({
    owner: OWNER,
    command: {
      kind: "create_monitor",
      body: {
        analysis: { kind: "audit_full", fullAuditPrice: browserPrice },
      },
    } as SeoCommand,
    briefViewer: viewer,
  });
  await mutateSeo({
    owner: OWNER,
    command: {
      kind: "request_analysis",
      body: { kind: "rankings" },
    } as SeoCommand,
    briefViewer: viewer,
  });
  expect(requestAnalysisMock).toHaveBeenNthCalledWith(1, OWNER, {
    kind: "audit_full",
    fullAuditPrice: price,
  });
  expect(createMonitorMock).toHaveBeenCalledWith(OWNER, {
    analysis: { kind: "audit_full", fullAuditPrice: price },
  });
  expect(requestAnalysisMock).toHaveBeenNthCalledWith(2, OWNER, {
    kind: "rankings",
  });
  const markets = [
    { countryCode: "DE", languageCode: "de" },
    { countryCode: "ES", languageCode: "es" },
  ];
  await mutateSeo({
    owner: OWNER,
    command: {
      kind: "request_analysis",
      markets,
      body: { kind: "audit_full", countryCode: "US", languageCode: "en" },
    } as SeoCommand,
    briefViewer: viewer,
  });
  expect(requestAnalysisMock).toHaveBeenLastCalledWith(OWNER, {
    kind: "audit_full",
    countryCode: "US",
    languageCode: "en",
    fullAuditPrice: {
      ...price,
      version: 2,
      marketMinimumCredits: 500,
      markets,
    },
  });
  // A cap goes on, so Core refuses it as a stale price instead of charging uncapped.
  await mutateSeo({
    owner: OWNER,
    command: {
      kind: "request_analysis",
      body: {
        kind: "audit_full",
        fullAuditPrice: { ...browserPrice, maxCredits: 750 },
      },
    } as SeoCommand,
    briefViewer: viewer,
  });
  expect(requestAnalysisMock).toHaveBeenLastCalledWith(OWNER, {
    kind: "audit_full",
    fullAuditPrice: { ...price, maxCredits: 750 },
  });
});

it.each(["request_analysis", "create_monitor"] as const)(
  "rejects a limited %s confirmation from a replaced session",
  async (kind) => {
    const analysis = { kind: "audit_full", allowLimitedAudit: true };
    const body = kind === "create_monitor" ? { analysis } : analysis;
    const result = await mutateSeo({
      owner: OWNER,
      command: { kind, body } as SeoCommand,
      briefViewer: {
        userId: "reader",
        organizationId: "team",
        sessionId: "previous",
      },
    });
    expect(result).toMatchObject({
      ok: false,
      error: { status: 409, kind: "seo_viewer_changed" },
    });
    expect(requestAnalysisMock).not.toHaveBeenCalled();
  },
);

it.each(["request_analysis", "create_monitor"] as const)(
  "rejects a Light %s confirmation from a replaced session",
  async (kind) => {
    const analysis = { kind: "audit_lite", lightAudit: true };
    const body = kind === "create_monitor" ? { analysis } : analysis;
    const result = await mutateSeo({
      owner: OWNER,
      command: { kind, body } as SeoCommand,
      briefViewer: {
        userId: "reader",
        organizationId: "team",
        sessionId: "previous",
      },
    });
    expect(result).toMatchObject({
      ok: false,
      error: { status: 409, kind: "seo_viewer_changed" },
    });
    expect(requestAnalysisMock).not.toHaveBeenCalled();
  },
);

it("returns only the safe refusal kind when Search Console access fails during launch", async () => {
  requestAnalysisMock.mockRejectedValueOnce(
    new CoreApiRequestError("private Google access details", {
      status: 409,
      kind: "seo_gsc_unavailable",
    }),
  );
  const result = await mutateSeo({
    owner: OWNER,
    command: {
      kind: "request_analysis",
      body: { kind: "audit_full" },
    } as SeoCommand,
    briefViewer: {
      userId: "reader",
      organizationId: "team",
      sessionId: CURRENT_SESSION_ID,
    },
  });
  expect(result).toMatchObject({
    ok: false,
    error: { status: 409, kind: "seo_gsc_unavailable" },
  });
  expect(result).not.toHaveProperty("error.message");
});

it("passes on the focus page and the properties of a batch audit's property refusal, and nothing else from the body", async () => {
  const viewer = {
    userId: "reader",
    organizationId: "team",
    sessionId: CURRENT_SESSION_ID,
  };
  const command = {
    kind: "request_analysis",
    body: { kind: "audit_full" },
  } as SeoCommand;
  requestAnalysisMock.mockRejectedValueOnce(
    new CoreApiRequestError("Choose a property. Site: blog.example.com.", {
      status: 409,
      kind: "seo_gsc_property",
      details: {
        error: "Conflict",
        message: "Choose a property. Site: blog.example.com.",
        kind: "seo_gsc_property",
        focusPageId: "page-2",
        searchConsolePropertyIds: ["sc-domain:example.com"],
      },
    }),
  );
  const result = await mutateSeo({
    owner: OWNER,
    command,
    briefViewer: viewer,
  });
  expect(result).toEqual({
    ok: false,
    error: {
      code: expect.any(String),
      kind: "seo_gsc_property",
      status: 409,
      propertyChoice: {
        focusPageId: "page-2",
        propertyIds: ["sc-domain:example.com"],
      },
    },
  });
  // A property refusal of one audit names no focus page: the one-property flow handles it.
  requestAnalysisMock.mockRejectedValueOnce(
    new CoreApiRequestError("Choose a property.", {
      status: 409,
      kind: "seo_gsc_property",
      details: {
        kind: "seo_gsc_property",
        searchConsolePropertyIds: ["sc-domain:example.com"],
      },
    }),
  );
  const single = await mutateSeo({
    owner: OWNER,
    command,
    briefViewer: viewer,
  });
  expect(single).not.toHaveProperty("error.propertyChoice");
  // No property the reader can read covers the site yet: the refusal still names its focus page.
  requestAnalysisMock.mockRejectedValueOnce(
    new CoreApiRequestError("Choose a property.", {
      status: 409,
      kind: "seo_gsc_property",
      details: {
        kind: "seo_gsc_property",
        focusPageId: "page-2",
        searchConsolePropertyIds: [],
      },
    }),
  );
  const uncovered = await mutateSeo({
    owner: OWNER,
    command,
    briefViewer: viewer,
  });
  expect(uncovered).toHaveProperty("error.propertyChoice", {
    focusPageId: "page-2",
    propertyIds: [],
  });
});

it("binds a per-run coverage decision to the viewer's session and forwards only that Run's approval", async () => {
  const command = {
    kind: "monitor_run_now",
    monitorId: MONITOR_ID,
    expectedRevision: 3,
    allowLimitedAudit: true,
  } as const;
  const viewer = {
    userId: "reader",
    organizationId: "team",
    sessionId: CURRENT_SESSION_ID,
  };
  const stale = await mutateSeo({
    owner: OWNER,
    command,
    briefViewer: { ...viewer, sessionId: "previous" },
  });
  expect(stale).toMatchObject({
    ok: false,
    error: { kind: "seo_viewer_changed" },
  });
  expect(runNowMock).not.toHaveBeenCalled();
  const result = await mutateSeo({
    owner: OWNER,
    command,
    briefViewer: viewer,
  });
  expect(result.ok).toBe(true);
  expect(runNowMock).toHaveBeenCalledWith(MONITOR_ID, {
    expectedRevision: 3,
    allowLimitedAudit: true,
  });
});

it("creates an audit without requesting a page check by default", async () => {
  createAuditMock.mockResolvedValue({
    ...seoTestWorkspace(),
    auditId: OWNER.id,
  });
  const result = await createSeoAuditAction({
    body: { name: "Example", firstPage: { url: "https://example.com/" } },
  });
  expect(result.ok).toBe(true);
  expect(requestAnalysisMock).not.toHaveBeenCalled();
});

it("starts the optional free page check of a new audit, and keeps the audit when that check does not start", async () => {
  const audit = { ...seoTestWorkspace(), auditId: OWNER.id };
  createAuditMock.mockResolvedValue(audit);
  requestAnalysisMock.mockRejectedValue(
    new CoreApiRequestError("refused", { status: 503 }),
  );
  const result = await createSeoAuditAction({
    includePageCheck: true,
    body: { name: "Example", firstPage: { url: "https://example.com/" } },
  });
  expect(result).toMatchObject({ ok: true, value: { auditId: OWNER.id } });
  expect(requestAnalysisMock).toHaveBeenCalledWith(
    OWNER,
    expect.objectContaining({ kind: "page_check", maxProviderCalls: 0 }),
  );
  expect(revalidatePathMock).toHaveBeenCalledWith("/seo");
  // A failed response can still follow a saved Task.
  expect(revalidatePathMock).toHaveBeenCalledWith("/tasks");
});

it("keys the first page check with the audit key, so a retried create starts one check", async () => {
  const audit = { ...seoTestWorkspace(), auditId: OWNER.id };
  createAuditMock.mockResolvedValue(audit);
  requestAnalysisMock.mockResolvedValue(audit);
  await createSeoAuditAction({
    includePageCheck: true,
    body: {
      name: "Example",
      firstPage: { url: "https://example.com/" },
      idempotencyKey: "form-key-0001",
    },
  });
  expect(requestAnalysisMock).toHaveBeenCalledWith(
    OWNER,
    expect.objectContaining({ idempotencyKey: "form-key-0001" }),
  );
});

it("asks Core for a crawl continuation on the server's price terms and keeps Core's refusal status", async () => {
  const command = {
    kind: "continue_crawl",
    continues: "b".repeat(64),
    idempotencyKey: "crawl-next-1",
  } as const;
  const viewer = {
    userId: "reader",
    organizationId: "team",
    sessionId: CURRENT_SESSION_ID,
  };
  const send = (briefViewer?: typeof viewer) =>
    mutateSeo({ owner: OWNER, command, briefViewer });
  // The price was confirmed by one session: another session's cookie never buys it.
  for (const stale of [undefined, { ...viewer, sessionId: "previous" }])
    expect(await send(stale)).toMatchObject({
      ok: false,
      error: { kind: "seo_viewer_changed" },
    });
  expect(continueCrawlMock).not.toHaveBeenCalled();
  expect(await send(viewer)).toMatchObject({ ok: true });
  expect(continueCrawlMock).toHaveBeenCalledExactlyOnceWith(OWNER, {
    continues: command.continues,
    price: { kind: "estimate", version: 1, minimumCredits: 100 },
    idempotencyKey: command.idempotencyKey,
  });
  expect(revalidatePathMock).toHaveBeenCalledWith("/tasks");
  continueCrawlMock.mockRejectedValueOnce(
    new CoreApiRequestError("Not enough credits", { status: 422 }),
  );
  expect(await send(viewer)).toMatchObject({
    ok: false,
    error: { status: 422 },
  });
});
