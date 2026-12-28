import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

export {};

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const NETWORK_HEADER = "x-sokosumi-network";
const CLIENTS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

/**
 * Every module in `lib/clients` that builds a Core client, with whether it
 * sends the person's Network. A new file fails the listing test until
 * someone decides which it is. The rest of the folder builds no client of its
 * own (it reads through one of these).
 */
const CLIENT_VERDICTS = {
  "core.client.ts": "sends",
  "core.browser.client.ts": "sends",
  "core.catalog.client.ts": "never",
  "core.notifications.browser.client.ts": "never",
  "core.preferences.browser.client.ts": "never",
} as const;

const NO_CLIENT_OF_THEIR_OWN = [
  "browser-network.ts",
  "core.admin-agents.ts",
  "core.cmo-video-formats.ts",
  "core.evals-admin.ts",
  "core.job-share.ts",
  "core.mailboxes.ts",
  "core.omi.ts",
  "core.request.ts",
  "core.shared.ts",
  "core.soko-bot-admin.ts",
  "core.soko-bot-avatars.ts",
  "core.soko-bot.ts",
  "core.studio-history.ts",
  "core.task-interest.ts",
  "core.task-subtasks.ts",
  "core.task-view.ts",
  "utils/build-core-chat-proxy-headers.ts",
  "utils/calendar-client-version-headers.ts",
  "utils/core-api-base-url.browser.ts",
  "utils/core-api-base-url.shared.ts",
  "utils/core-api-base-url.ts",
  "utils/core-request-id.ts",
  "utils/proxy-core-file-content.ts",
];

/**
 * Clients built outside `lib/clients`. They stay Mainnet in this slice (35-x
 * decides each); the test only fails when one is moved or removed, so the
 * decision is revisited then.
 */
const CLIENTS_OUTSIDE_THE_FOLDER = [
  "../../app/(app)/developer/components/oauth-clients/create-oauth-client-dialog.tsx",
  "../../app/(app)/developer/components/oauth-clients/hooks/use-oauth-clients.ts",
  "../../app/share/rooms/[token]/questions/route.ts",
  "../services/data-room-viewer.server.ts",
  "../services/drive-share.server.ts",
  "../services/utm.service.ts",
];

const headersMock = vi.fn();
const readRouteSessionMock = vi.fn();

vi.mock("next/headers", () => ({ headers: () => headersMock() }));
vi.mock("@/lib/auth/route-session", () => ({
  readRouteSession: () => readRouteSessionMock(),
}));
vi.mock("@/lib/clients/utils/core-api-base-url", () => ({
  getServerCoreApiBaseUrl: () => "http://core.test/v1",
  getCoreApiBaseUrl: () => "http://core.test/v1",
}));
vi.mock("@/lib/clients/utils/core-api-base-url.browser", () => ({
  getBrowserCoreApiBaseUrl: () => "http://core.test/v1",
}));

const requests: {
  url: string;
  headers: Headers;
  method?: string;
  credentials?: RequestCredentials;
  cache?: RequestCache;
  status: number;
  responseHeaders: [string, string][];
  responseBody: string;
}[] = [];
const mainnetComparisons: unknown[] = [];
afterAll(() => {
  if (process.env.NETWORK_CACHE_MAINNET_REPORT)
    writeFileSync(
      process.env.NETWORK_CACHE_MAINNET_REPORT,
      JSON.stringify(mainnetComparisons, null, 2),
    );
});
const page = { cookie: "" };

function workspacesBody() {
  return {
    data: {
      workspaces: [
        {
          id: WORKSPACE_A,
          kind: "organization",
          name: "Workspace",
          organizationId: "org-a",
          slug: "org-a",
          logo: null,
          websiteUrl: null,
          role: null,
          memberCount: 2,
          enabledSocialProviders: [],
          preferred: false,
          canUsePreprod: true,
        },
      ],
      pendingInvitationCount: 0,
    },
    meta: { timestamp: "2026-12-01T00:00:00.000Z" },
  };
}

/** Every request reaches this stub; the answer is a body no operation can parse. */
function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === "string" ? url : String(url);
      const body = target.includes("/workspaces")
        ? workspacesBody()
        : target.includes("/tasks/summary")
          ? {
              data: { awaitingInput: 1 },
              meta: { timestamp: "2026-12-01T00:00:00.000Z" },
            }
          : target.includes("/tasks?")
            ? {
                data: [
                  {
                    id: "waiting-task",
                    name: "Waiting Task",
                    status: "INPUT_REQUIRED",
                    createdAt: "2026-12-01T00:00:00.000Z",
                    updatedAt: "2026-12-01T00:00:00.000Z",
                    statusSince: "2026-12-01T00:00:00.000Z",
                  },
                ],
                meta: { timestamp: "2026-12-01T00:00:00.000Z" },
              }
            : target.includes("/history")
              ? { data: [] }
              : {};
      const response = new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      requests.push({
        url: target,
        headers: new Headers(init?.headers),
        method: init?.method,
        credentials: init?.credentials,
        cache: init?.cache,
        status: response.status,
        responseHeaders: [...response.headers],
        responseBody: await response.clone().text(),
      });
      return response;
    }),
  );
}

/** The one request that is not the decision's own Workspaces read. */
function operationRequests() {
  return requests.filter((request) => !request.url.includes("/workspaces"));
}

function situationWherePreprodIsChosen() {
  const cookie = `sokosumi_network=preprod:${WORKSPACE_A}`;
  headersMock.mockResolvedValue(new Headers({ cookie }));
  readRouteSessionMock.mockResolvedValue({
    status: "authenticated",
    session: { session: { activeOrganizationId: "org-a" } },
  });
  page.cookie = cookie;
}

/** Calls the module's own exported builder once, ignoring what it answers. */
const CALLS: Record<keyof typeof CLIENT_VERDICTS, () => Promise<unknown>> = {
  "core.client.ts": async () =>
    (await import("../core.client")).coreClient.getMyBadgeCampaigns(),
  "core.browser.client.ts": async () => {
    const { setHydratedPreprodWorkspaceId } = await import(
      "../browser-network"
    );
    setHydratedPreprodWorkspaceId(WORKSPACE_A);
    return (
      await import("../core.browser.client")
    ).coreClient.getMyBadgeCampaigns();
  },
  "core.catalog.client.ts": async () =>
    (await import("../core.catalog.client"))
      .createCoreCatalogClient("http://core.test/v1")
      .getCategories(),
  "core.notifications.browser.client.ts": async () =>
    (
      await import("../core.notifications.browser.client")
    ).notificationsBrowserClient.getPushDevices(),
  "core.preferences.browser.client.ts": async () =>
    (
      await import("../core.preferences.browser.client")
    ).preferencesBrowserClient.getMyPreferences(),
};

function sourceFilesOfTheFolder(directory: string, prefix = ""): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      return entry.name === "__tests__"
        ? []
        : sourceFilesOfTheFolder(
            path.join(directory, entry.name),
            `${relative}/`,
          );
    }
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [relative]
      : [];
  });
}

describe("every Core client of Web and the Network", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    requests.length = 0;
    page.cookie = "";
    vi.stubGlobal("document", page);
    stubFetch();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["mainnet", "preprod"] as const)(
    "cancels a %s cache read when the choice changes before dispatch",
    async (network) => {
      const { setHydratedPreprodWorkspaceId } = await import(
        "../browser-network"
      );
      setHydratedPreprodWorkspaceId(WORKSPACE_A);
      page.cookie =
        network === "preprod" ? `sokosumi_network=preprod:${WORKSPACE_A}` : "";
      const { getNetworkCoreClient } = await import("../core.browser.client");
      const { QueryClient, CancelledError } = await import(
        "@tanstack/react-query"
      );
      const client = new QueryClient();
      const queryKey = [network, "history"];
      const reading = client.fetchQuery({
        queryKey,
        retry: 3,
        queryFn: (context) =>
          getNetworkCoreClient(network, context).getHistory({ limit: 50 }),
      });
      page.cookie =
        network === "mainnet" ? `sokosumi_network=preprod:${WORKSPACE_A}` : "";
      await expect(reading).rejects.toBeInstanceOf(CancelledError);
      expect(operationRequests()).toEqual([]);
      expect(client.getQueryData(queryKey)).toBeUndefined();
      expect(client.getQueryState(queryKey)?.fetchFailureCount).toBe(0);
      client.clear();
    },
  );

  it("uses the captured Network after a choice changes and returns before dispatch", async () => {
    const { setHydratedPreprodWorkspaceId } = await import(
      "../browser-network"
    );
    setHydratedPreprodWorkspaceId(WORKSPACE_A);
    const { getNetworkCoreClient } = await import("../core.browser.client");
    const { QueryClient } = await import("@tanstack/react-query");
    const client = new QueryClient();
    const reading = client.fetchQuery({
      queryKey: ["history"],
      queryFn: (context) =>
        getNetworkCoreClient("mainnet", context).getHistory({ limit: 50 }),
    });
    page.cookie = `sokosumi_network=preprod:${WORKSPACE_A}`;
    page.cookie = "";
    await expect(reading).resolves.toMatchObject({ data: [] });
    expect(operationRequests()).toHaveLength(1);
    expect(operationRequests()[0]?.headers.get(NETWORK_HEADER)).toBe(null);
    client.clear();
  });

  it.each(["", "sokosumi_network=mainnet", "sokosumi_network=invalid"])(
    "keeps Mainnet requests identical for %s",
    async (cookie) => {
      page.cookie = cookie;
      vi.spyOn(crypto, "randomUUID").mockReturnValue(
        "00000000-0000-0000-0000-000000000001",
      );
      const { coreClient, getNetworkCoreClient } = await import(
        "../core.browser.client"
      );
      const base = await coreClient.getHistory({ limit: 50 });
      const { QueryClient } = await import("@tanstack/react-query");
      const client = new QueryClient();
      const head = await client.fetchQuery({
        queryKey: ["history"],
        queryFn: (context) =>
          getNetworkCoreClient("mainnet", context).getHistory({ limit: 50 }),
      });
      client.clear();
      mainnetComparisons.push({
        cookie,
        base: {
          ...operationRequests()[0],
          headers: [...operationRequests()[0].headers],
          data: base,
        },
        head: {
          ...operationRequests()[1],
          headers: [...operationRequests()[1].headers],
          data: head,
        },
      });
      expect(head).toEqual(base);
      expect(operationRequests()).toHaveLength(2);
      expect(
        operationRequests().map((request) => ({
          url: request.url,
          headers: [...request.headers],
        }))[1],
      ).toEqual(
        operationRequests().map((request) => ({
          url: request.url,
          headers: [...request.headers],
        }))[0],
      );
      expect(readRouteSessionMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    { cookie: "", organizationId: null },
    { cookie: "", organizationId: "org-a" },
    { cookie: "sokosumi_network=mainnet", organizationId: null },
    { cookie: "sokosumi_network=mainnet", organizationId: "org-a" },
    { cookie: "sokosumi_network=invalid", organizationId: null },
    { cookie: "sokosumi_network=invalid", organizationId: "org-a" },
  ])(
    "keeps the Mainnet Needs-you query identical for $cookie / $organizationId",
    async ({ cookie, organizationId }) => {
      page.cookie = cookie;
      vi.spyOn(crypto, "randomUUID").mockReturnValue(
        "00000000-0000-0000-0000-000000000001",
      );
      const { coreClient } = await import("../core.browser.client");
      const { QueryClient } = await import("@tanstack/react-query");
      const { needsYouTasksQueryOptions } = await import(
        "@/queries/needs-you-tasks"
      );
      const scope = organizationId ? "workspace" : "owned";
      // The unbound reads and key are origin/main's Needs-you contract.
      const [summary, list] = await Promise.all([
        coreClient.getTasksSummary({ scope }),
        coreClient.getTasks({
          scope,
          status: [
            "GRANT_PENDING",
            "INPUT_REQUIRED",
            "APPROVAL_REQUIRED",
            "AUTHENTICATION_REQUIRED",
            "OUT_OF_CREDITS",
          ],
          includeSubtasks: "true",
          sort: "updatedAt",
          limit: 50,
        }),
      ]);
      const base = requests.slice();
      const client = new QueryClient();
      const cancel = vi.spyOn(client, "cancelQueries");
      const options = needsYouTasksQueryOptions("user-1", organizationId);
      const result = await client.fetchQuery(options);
      const head = requests.slice(base.length);
      const record = (request: (typeof requests)[number]) => ({
        ...request,
        headers: [...request.headers],
      });
      mainnetComparisons.push({
        operation: "needs-you-tasks",
        cookie,
        organizationId,
        queryKey: options.queryKey,
        base: base.map(record),
        head: head.map(record),
      });
      expect(options.queryKey).toEqual([
        "needs-you-tasks",
        "user-1",
        organizationId,
        false,
      ]);
      expect(base).toHaveLength(2);
      expect(head.map(record)).toEqual(base.map(record));
      expect(result).toEqual({
        count: summary.data.awaitingInput,
        tasks: list.data,
      });
      expect(client.getQueryData(options.queryKey)).toEqual(result);
      expect(cancel).not.toHaveBeenCalled();
      expect(
        head.every((request) => !request.headers.has(NETWORK_HEADER)),
      ).toBe(true);
      expect(readRouteSessionMock).not.toHaveBeenCalled();
      client.clear();
    },
  );

  it.each([403, 503])(
    "keeps Mainnet HTTP %s failures identical",
    async (status) => {
      const { coreClient, getNetworkCoreClient, CoreApiRequestError } =
        await import("../core.browser.client");
      const { QueryClient } = await import("@tanstack/react-query");
      const calls: {
        url: string;
        headers: [string, string][];
        status: number;
        responseBody: string;
      }[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
          const response = Response.json(
            { message: "Unavailable", kind: "service_unavailable" },
            { status },
          );
          calls.push({
            url,
            headers: [...new Headers(init?.headers)],
            status: response.status,
            responseBody: await response.clone().text(),
          });
          return response;
        }),
      );
      vi.spyOn(crypto, "randomUUID").mockReturnValue(
        "00000000-0000-0000-0000-000000000001",
      );
      function failure(error: unknown) {
        if (!(error instanceof CoreApiRequestError)) throw error;
        return {
          message: error.message,
          status: error.status,
          kind: error.kind,
          details: error.details,
          requestId: error.requestId,
        };
      }
      const base = await coreClient.getHistory({ limit: 50 }).catch(failure);
      const client = new QueryClient();
      const head = await client
        .fetchQuery({
          queryKey: ["history"],
          retry: false,
          queryFn: (context) =>
            getNetworkCoreClient("mainnet", context).getHistory({ limit: 50 }),
        })
        .catch(failure);
      mainnetComparisons.push({
        httpStatus: status,
        base: { ...calls[0], failure: base },
        head: { ...calls[1], failure: head },
      });
      expect(head).toEqual(base);
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual(calls[0]);
      expect(calls[0].headers.some(([name]) => name === NETWORK_HEADER)).toBe(
        false,
      );
      client.clear();
    },
  );

  it("lists every module of lib/clients, so a new client gets a verdict", () => {
    expect(sourceFilesOfTheFolder(CLIENTS_DIR).sort()).toEqual(
      [...Object.keys(CLIENT_VERDICTS), ...NO_CLIENT_OF_THEIR_OWN].sort(),
    );
  });

  it("keeps the clients built outside the folder where they are", () => {
    for (const relative of CLIENTS_OUTSIDE_THE_FOLDER) {
      expect(() =>
        readdirSync(path.dirname(path.resolve(CLIENTS_DIR, relative))),
      ).not.toThrow();
      expect(
        readdirSync(path.dirname(path.resolve(CLIENTS_DIR, relative))),
      ).toContain(path.basename(relative));
    }
  });

  it.each(Object.entries(CLIENT_VERDICTS))(
    "%s: %s the chosen Network",
    async (file, verdict) => {
      situationWherePreprodIsChosen();

      await CALLS[file as keyof typeof CLIENT_VERDICTS]().catch(
        () => undefined,
      );

      const operations = operationRequests();
      expect(operations).toHaveLength(1);
      expect(operations[0]?.headers.get(NETWORK_HEADER)).toBe(
        verdict === "sends" ? "preprod" : null,
      );
    },
  );

  it.each(
    Object.entries(CLIENT_VERDICTS).filter(
      ([, verdict]) => verdict === "never",
    ),
  )("%s reads no Workspaces for the decision", async (file) => {
    situationWherePreprodIsChosen();

    await CALLS[file as keyof typeof CLIENT_VERDICTS]().catch(() => undefined);

    expect(readRouteSessionMock).not.toHaveBeenCalled();
    expect(requests.filter((r) => r.url.includes("/workspaces"))).toEqual([]);
  });
});
