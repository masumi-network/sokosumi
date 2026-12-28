import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ComposioApiError } from "@/clients/composio.client";
import { ComposioToolError } from "@/clients/social-post-providers/tools";

const { createSessionMock, executeToolMock, deleteSessionMock, warnMock } =
  vi.hoisted(() => ({
    createSessionMock: vi.fn(),
    executeToolMock: vi.fn(),
    deleteSessionMock: vi.fn(),
    warnMock: vi.fn(),
  }));

vi.mock("@/lib/evlog", () => ({ tryUseLogger: () => ({ warn: warnMock }) }));

vi.mock("@/clients/composio.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/composio.client")>()),
  deleteComposioToolSession: deleteSessionMock,
}));
vi.mock("@/clients/social-post-providers/tools", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/clients/social-post-providers/tools")
  >()),
  createComposioToolSession: createSessionMock,
  executeComposioTool: executeToolMock,
}));

import {
  createMetaCampaign,
  deleteMetaCampaign,
  listMetaAdAccounts,
  listMetaCampaignDailyMetrics,
  listMetaCampaigns,
  updateMetaCampaign,
} from "./meta-ads";

const input = {
  connectedAccountId: "ca_meta",
  executorUserId: "sokosumi:project-executor:project_1",
};

describe("listMetaAdAccounts", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    createSessionMock.mockResolvedValue("sess_1");
  });

  it("maps ad accounts from the data list", async () => {
    executeToolMock.mockResolvedValue({
      data: [
        {
          id: "act_1",
          name: "Brand",
          currency: "EUR",
          timezone_name: "Europe/Berlin",
        },
        { id: "2", currency: "USD" },
      ],
    });
    expect(await listMetaAdAccounts(input)).toEqual([
      {
        externalAccountId: "act_1",
        name: "Brand",
        currency: "EUR",
        timeZone: "Europe/Berlin",
      },
      {
        externalAccountId: "act_2",
        name: "act_2",
        currency: "USD",
        timeZone: null,
      },
    ]);
    expect(createSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolkitSlug: "metaads",
        connectedAccountId: "ca_meta",
        toolSlugs: ["METAADS_GET_AD_ACCOUNTS"],
      }),
    );
    expect(deleteSessionMock).toHaveBeenCalledWith(
      "sess_1",
      expect.any(String),
    );
  });

  it("returns nothing when the user has no ad accounts", async () => {
    executeToolMock.mockResolvedValue({ data: [] });
    expect(await listMetaAdAccounts(input)).toEqual([]);
  });

  it("raises an account without a currency", async () => {
    executeToolMock.mockResolvedValue({ data: [{ id: "act_1" }] });
    await expect(listMetaAdAccounts(input)).rejects.toThrow(/invalid response/);
  });
});

describe("listMetaCampaigns", () => {
  const NOW = new Date("2026-10-13T15:30:00.000Z");
  const campaignInput = {
    ...input,
    adAccountId: "act_1",
    currency: "EUR",
    range: "LAST_7_DAYS" as const,
  };

  const campaignList = {
    data: [
      {
        id: "10",
        name: "Reach",
        status: "ACTIVE",
        effective_status: "ACTIVE",
        objective: "OUTCOME_AWARENESS",
        daily_budget: "2550",
      },
      {
        // No insights row: it spent nothing in the range.
        id: "11",
        name: "Paused",
        status: "PAUSED",
        effective_status: "CAMPAIGN_PAUSED",
        objective: "OUTCOME_TRAFFIC",
      },
      {
        id: "12",
        name: "Done",
        status: "ACTIVE",
        effective_status: "COMPLETED",
        objective: "OUTCOME_SALES",
        daily_budget: "1000",
      },
      {
        id: "14",
        name: "Odd",
        status: "ACTIVE",
        effective_status: "IN_PROCESS",
      },
    ],
  };

  const insights = {
    data: [
      {
        campaign_id: "10",
        spend: "12.345",
        impressions: "2000",
        clicks: "50",
        conversions: [{ value: "2" }, { value: "1.5" }],
      },
      {
        campaign_id: "12",
        spend: "3.00",
        impressions: "100",
        clicks: "0",
        conversions: "0",
      },
    ],
  };

  function mockTools(list: unknown, rows: unknown) {
    executeToolMock.mockImplementation(async (call: { toolSlug: string }) =>
      call.toolSlug === "METAADS_LIST_CAMPAIGNS" ? list : rows,
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    createSessionMock.mockResolvedValue("sess_1");
    mockTools(campaignList, insights);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("merges campaigns with insights and maps the effective status", async () => {
    expect(await listMetaCampaigns(campaignInput)).toEqual([
      {
        id: "10",
        name: "Reach",
        status: "ACTIVE",
        objective: "OUTCOME_AWARENESS",
        dailyBudget: 25.5,
        spend: 12.35,
        impressions: 2000,
        clicks: 50,
        ctr: 0.025,
        cpc: 0.25,
        conversions: 3.5,
      },
      {
        id: "11",
        name: "Paused",
        status: "PAUSED",
        objective: "OUTCOME_TRAFFIC",
        dailyBudget: null,
        spend: 0,
        impressions: 0,
        clicks: 0,
        ctr: null,
        cpc: null,
        conversions: 0,
      },
      {
        // Zero clicks: cpc is null, not Infinity.
        id: "12",
        name: "Done",
        status: "OTHER",
        objective: "OUTCOME_SALES",
        dailyBudget: 10,
        spend: 3,
        impressions: 100,
        clicks: 0,
        ctr: 0,
        cpc: null,
        conversions: 0,
      },
      {
        id: "14",
        name: "Odd",
        status: "OTHER",
        objective: null,
        dailyBudget: null,
        spend: 0,
        impressions: 0,
        clicks: 0,
        ctr: null,
        cpc: null,
        conversions: 0,
      },
    ]);
  });

  it("returns an empty list for an account without campaigns", async () => {
    mockTools({ data: [] }, { data: [] });
    expect(await listMetaCampaigns(campaignInput)).toEqual([]);
  });

  it("asks for campaigns with a field array", async () => {
    await listMetaCampaigns(campaignInput);
    expect(executeToolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolSlug: "METAADS_LIST_CAMPAIGNS",
        arguments: expect.objectContaining({
          ad_account_id: "act_1",
          fields: [
            "id",
            "name",
            "status",
            "effective_status",
            "objective",
            "daily_budget",
          ],
        }),
      }),
    );
  });

  it("asks for campaign-level insights over complete days and pins the two tools", async () => {
    await listMetaCampaigns({ ...campaignInput, range: "LAST_30_DAYS" });
    expect(executeToolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolSlug: "METAADS_GET_INSIGHTS",
        arguments: expect.objectContaining({
          object_id: "act_1",
          level: "campaign",
          fields: [
            "campaign_id",
            "spend",
            "impressions",
            "clicks",
            "conversions",
          ],
          time_range: { since: "2026-09-13", until: "2026-10-12" },
        }),
      }),
    );
    expect(createSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolkitSlug: "metaads",
        connectedAccountId: "ca_meta",
        toolSlugs: ["METAADS_LIST_CAMPAIGNS", "METAADS_GET_INSIGHTS"],
      }),
    );
    expect(deleteSessionMock).toHaveBeenCalledWith(
      "sess_1",
      expect.any(String),
    );
  });

  it("raises a Composio tool error and still deletes the session", async () => {
    executeToolMock.mockRejectedValue(
      new ComposioToolError({ message: "refused" }),
    );
    await expect(listMetaCampaigns(campaignInput)).rejects.toBeInstanceOf(
      ComposioToolError,
    );
    expect(deleteSessionMock).toHaveBeenCalled();
  });

  // Meta's own offsets, not the currency's decimals: TWD and CRC count
  // whole units though they have cents, BHD and JOD count hundredths though
  // they have thousandths.
  it.each([
    ["JPY", 5000],
    ["TWD", 5000],
    ["CRC", 5000],
    ["HUF", 5000],
    ["BHD", 50],
    ["JOD", 50],
    ["EUR", 50],
  ])("converts a %s budget with Meta's units", async (currency, expected) => {
    mockTools(
      { data: [{ id: "10", name: "Budget", daily_budget: "5000" }] },
      { data: [] },
    );
    const [campaign] = await listMetaCampaigns({ ...campaignInput, currency });
    expect(campaign?.dailyBudget).toBe(expected);
  });

  it.each([null, {}, { unexpected: true }])(
    "raises a payload without a data list (%j) instead of returning nothing",
    async (payload) => {
      mockTools(payload, insights);
      await expect(listMetaCampaigns(campaignInput)).rejects.toBeInstanceOf(
        ComposioApiError,
      );
    },
  );

  it("follows paging cursors for campaigns and insights and merges the pages", async () => {
    executeToolMock.mockImplementation(
      async (call: { toolSlug: string; arguments: { after?: string } }) => {
        const isList = call.toolSlug === "METAADS_LIST_CAMPAIGNS";
        if (!call.arguments.after) {
          return {
            data: isList
              ? [{ id: "10", name: "One", status: "ACTIVE" }]
              : [
                  {
                    campaign_id: "10",
                    spend: "1",
                    impressions: "10",
                    clicks: "1",
                  },
                ],
            paging: { cursors: { after: "page2" } },
          };
        }
        // Last page, without a further cursor.
        return {
          data: isList
            ? [{ id: "11", name: "Two", status: "PAUSED" }]
            : [
                {
                  campaign_id: "11",
                  spend: "2",
                  impressions: "20",
                  clicks: "2",
                },
              ],
          paging: { cursors: { before: "page1" } },
        };
      },
    );
    const campaigns = await listMetaCampaigns(campaignInput);
    expect(campaigns.map((c) => [c.id, c.spend])).toEqual([
      ["10", 1],
      ["11", 2],
    ]);
    expect(executeToolMock).toHaveBeenCalledTimes(4);
    expect(warnMock).not.toHaveBeenCalled();
  });

  it("stops at ten pages per tool, logs, and returns what it has", async () => {
    executeToolMock.mockImplementation(async (call: { toolSlug: string }) => ({
      data:
        call.toolSlug === "METAADS_LIST_CAMPAIGNS"
          ? [{ id: "10", name: "One", status: "ACTIVE" }]
          : [{ campaign_id: "10", spend: "1", impressions: "10", clicks: "1" }],
      paging: { cursors: { after: "more" } },
    }));
    const campaigns = await listMetaCampaigns(campaignInput);
    expect(executeToolMock).toHaveBeenCalledTimes(20);
    expect(campaigns).toHaveLength(10);
    expect(warnMock).toHaveBeenCalled();
  });

  it("raises a row that does not match the expected shape", async () => {
    mockTools({ data: [{ name: "no id" }] }, insights);
    await expect(listMetaCampaigns(campaignInput)).rejects.toThrow(
      /invalid response/,
    );
  });
});

describe("updateMetaCampaign", () => {
  const update = {
    ...input,
    adAccountId: "act_1",
    campaignId: "10",
  };
  const campaignObject = (overrides: Record<string, unknown> = {}) => ({
    id: "10",
    account_id: "1",
    objective: "OUTCOME_TRAFFIC",
    daily_budget: "2550",
    ...overrides,
  });
  const saved = { success: true };
  const writes = () =>
    executeToolMock.mock.calls
      .map(([call]) => call)
      .filter((call) => call.toolSlug === "METAADS_UPDATE_CAMPAIGN");

  beforeEach(() => {
    vi.resetAllMocks();
    createSessionMock.mockResolvedValue("sess_1");
    executeToolMock.mockImplementation(async (call: { toolSlug: string }) =>
      call.toolSlug === "METAADS_GET_OBJECT" ? campaignObject() : saved,
    );
  });

  it("reads the campaign's account before writing", async () => {
    await updateMetaCampaign({ ...update, status: "PAUSED" });
    expect(executeToolMock.mock.calls[0]?.[0]).toMatchObject({
      toolSlug: "METAADS_GET_OBJECT",
      arguments: {
        object_id: "10",
        fields: ["id", "account_id", "objective", "daily_budget", "status"],
      },
    });
  });

  it.each(["ACTIVE", undefined])(
    "returns 409 without writing when onlyWhilePaused and the status is %s",
    async (status) => {
      executeToolMock.mockResolvedValue(campaignObject({ status }));
      await expect(
        updateMetaCampaign({
          ...update,
          dailyBudget: 9,
          onlyWhilePaused: true,
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: "An agent changes a campaign only while it is paused",
      });
      expect(writes()).toEqual([]);
    },
  );

  it("changes the budget of a paused campaign when onlyWhilePaused", async () => {
    executeToolMock.mockImplementation(async (call: { toolSlug: string }) =>
      call.toolSlug === "METAADS_GET_OBJECT"
        ? campaignObject({ status: "PAUSED" })
        : saved,
    );
    await updateMetaCampaign({
      ...update,
      dailyBudget: 9,
      onlyWhilePaused: true,
    });
    expect(writes().map((call) => call.arguments)).toEqual([
      { campaign_id: "10", daily_budget: 9 },
    ]);
  });

  it("sets the status", async () => {
    await updateMetaCampaign({ ...update, status: "ACTIVE" });
    expect(writes().map((call) => call.arguments)).toEqual([
      { campaign_id: "10", status: "ACTIVE" },
    ]);
  });

  it("sets the budget as a decimal in the account currency", async () => {
    await updateMetaCampaign({ ...update, dailyBudget: 12.34 });
    expect(writes().map((call) => call.arguments)).toEqual([
      { campaign_id: "10", daily_budget: 12.34 },
    ]);
  });

  it("sends status and budget in one call", async () => {
    await updateMetaCampaign({ ...update, status: "PAUSED", dailyBudget: 20 });
    expect(writes().map((call) => call.arguments)).toEqual([
      { campaign_id: "10", status: "PAUSED", daily_budget: 20 },
    ]);
    expect(createSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolkitSlug: "metaads",
        toolSlugs: ["METAADS_GET_OBJECT", "METAADS_UPDATE_CAMPAIGN"],
      }),
    );
  });

  it("accepts an account id with the act_ prefix", async () => {
    executeToolMock.mockImplementation(async (call: { toolSlug: string }) =>
      call.toolSlug === "METAADS_GET_OBJECT"
        ? campaignObject({ account_id: "act_1" })
        : saved,
    );
    await updateMetaCampaign({ ...update, status: "PAUSED" });
    expect(writes()).toHaveLength(1);
  });

  it("returns 404 without writing for a campaign of another ad account", async () => {
    executeToolMock.mockResolvedValue(campaignObject({ account_id: "2" }));
    await expect(
      updateMetaCampaign({ ...update, status: "PAUSED" }),
    ).rejects.toMatchObject({ status: 404 });
    expect(writes()).toEqual([]);
    expect(deleteSessionMock).toHaveBeenCalled();
  });

  it("returns 404 without writing for an object that is not a campaign", async () => {
    // An ad set has an account and a daily budget, but no campaign objective.
    executeToolMock.mockResolvedValue(
      campaignObject({ objective: undefined, campaign_id: "9" }),
    );
    await expect(
      updateMetaCampaign({ ...update, status: "PAUSED" }),
    ).rejects.toMatchObject({ status: 404 });
    expect(writes()).toEqual([]);
  });

  it("raises a campaign without an account id instead of writing", async () => {
    executeToolMock.mockResolvedValue({ id: "10" });
    await expect(
      updateMetaCampaign({ ...update, status: "PAUSED" }),
    ).rejects.toThrow(/invalid response/);
    expect(writes()).toEqual([]);
  });

  it.each([{ daily_budget: null }, { daily_budget: undefined }])(
    "returns 409 without any write when the budget is on the ad sets (%j)",
    async (overrides) => {
      executeToolMock.mockResolvedValue(campaignObject(overrides));
      await expect(
        updateMetaCampaign({ ...update, status: "PAUSED", dailyBudget: 9 }),
      ).rejects.toMatchObject({ status: 409 });
      expect(writes()).toEqual([]);
    },
  );

  it("still changes status for a campaign whose budget is on its ad sets", async () => {
    executeToolMock.mockImplementation(async (call: { toolSlug: string }) =>
      call.toolSlug === "METAADS_GET_OBJECT"
        ? campaignObject({ daily_budget: null })
        : saved,
    );
    await updateMetaCampaign({ ...update, status: "PAUSED" });
    expect(writes()).toHaveLength(1);
  });

  it("raises a provider error and still deletes the session", async () => {
    executeToolMock.mockImplementation(async (call: { toolSlug: string }) => {
      if (call.toolSlug === "METAADS_GET_OBJECT") return campaignObject();
      throw new ComposioToolError({ message: "refused" });
    });
    await expect(
      updateMetaCampaign({ ...update, status: "PAUSED" }),
    ).rejects.toBeInstanceOf(ComposioToolError);
    expect(deleteSessionMock).toHaveBeenCalled();
  });

  it.each([
    ["success false", { success: false }],
    ["no payload", {}],
    ["null", null],
  ])(
    "raises a tool error when the update returns %s",
    async (_name, result) => {
      executeToolMock.mockImplementation(async (call: { toolSlug: string }) =>
        call.toolSlug === "METAADS_GET_OBJECT" ? campaignObject() : result,
      );
      await expect(
        updateMetaCampaign({ ...update, status: "PAUSED" }),
      ).rejects.toBeInstanceOf(ComposioToolError);
    },
  );
});

describe("deleteMetaCampaign", () => {
  const remove = { ...input, adAccountId: "act_1", campaignId: "10" };
  const campaignObject = (overrides: Record<string, unknown> = {}) => ({
    id: "10",
    account_id: "1",
    objective: "OUTCOME_TRAFFIC",
    ...overrides,
  });
  const writes = () =>
    executeToolMock.mock.calls
      .map(([call]) => call)
      .filter((call) => call.toolSlug === "METAADS_UPDATE_CAMPAIGN");

  beforeEach(() => {
    vi.resetAllMocks();
    createSessionMock.mockResolvedValue("sess_1");
    executeToolMock.mockImplementation(async (call: { toolSlug: string }) =>
      call.toolSlug === "METAADS_GET_OBJECT"
        ? campaignObject()
        : { success: true },
    );
  });

  it("reads the campaign's account, then sets status DELETED in one call", async () => {
    await deleteMetaCampaign(remove);
    expect(executeToolMock.mock.calls[0]?.[0]).toMatchObject({
      toolSlug: "METAADS_GET_OBJECT",
      arguments: { object_id: "10" },
    });
    expect(writes().map((call) => call.arguments)).toEqual([
      { campaign_id: "10", status: "DELETED" },
    ]);
    expect(createSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolkitSlug: "metaads",
        toolSlugs: ["METAADS_GET_OBJECT", "METAADS_UPDATE_CAMPAIGN"],
      }),
    );
    expect(deleteSessionMock).toHaveBeenCalled();
  });

  it("returns 404 without deleting a campaign of another ad account", async () => {
    executeToolMock.mockResolvedValue(campaignObject({ account_id: "2" }));
    await expect(deleteMetaCampaign(remove)).rejects.toMatchObject({
      status: 404,
    });
    expect(writes()).toEqual([]);
    expect(deleteSessionMock).toHaveBeenCalled();
  });

  it("returns 404 without deleting an object that is not a campaign", async () => {
    executeToolMock.mockResolvedValue(campaignObject({ objective: undefined }));
    await expect(deleteMetaCampaign(remove)).rejects.toMatchObject({
      status: 404,
    });
    expect(writes()).toEqual([]);
  });

  it.each([
    ["success false", { success: false }],
    ["no payload", {}],
    ["null", null],
  ])(
    "raises a tool error when the delete returns %s",
    async (_name, result) => {
      executeToolMock.mockImplementation(async (call: { toolSlug: string }) =>
        call.toolSlug === "METAADS_GET_OBJECT" ? campaignObject() : result,
      );
      await expect(deleteMetaCampaign(remove)).rejects.toBeInstanceOf(
        ComposioToolError,
      );
    },
  );
});

describe("createMetaCampaign", () => {
  const create = {
    ...input,
    adAccountId: "act_1",
    name: "Spring sale",
    dailyBudget: 12.34,
    objective: "OUTCOME_TRAFFIC" as const,
  };

  beforeEach(() => {
    vi.resetAllMocks();
    createSessionMock.mockResolvedValue("sess_1");
    executeToolMock.mockResolvedValue({ id: "120001", success: true });
  });

  it("creates a paused campaign with a decimal daily budget and returns its id", async () => {
    await expect(createMetaCampaign(create)).resolves.toBe("120001");
    expect(executeToolMock).toHaveBeenCalledTimes(1);
    expect(executeToolMock.mock.calls[0]?.[0]).toMatchObject({
      toolSlug: "METAADS_CREATE_CAMPAIGN",
      arguments: {
        account_id: "act_1",
        name: "Spring sale",
        objective: "OUTCOME_TRAFFIC",
        status: "PAUSED",
        daily_budget: 12.34,
        special_ad_categories: [],
      },
    });
    expect(createSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolkitSlug: "metaads",
        toolSlugs: ["METAADS_CREATE_CAMPAIGN"],
      }),
    );
    expect(deleteSessionMock).toHaveBeenCalled();
  });

  it("prefixes an account id that lacks act_", async () => {
    await createMetaCampaign({ ...create, adAccountId: "1" });
    expect(executeToolMock.mock.calls[0]?.[0].arguments.account_id).toBe(
      "act_1",
    );
  });

  it("raises a provider error and still deletes the session", async () => {
    executeToolMock.mockRejectedValue(
      new ComposioToolError({ message: "refused" }),
    );
    await expect(createMetaCampaign(create)).rejects.toBeInstanceOf(
      ComposioToolError,
    );
    expect(deleteSessionMock).toHaveBeenCalled();
  });

  it("raises a tool error when the create reports success false", async () => {
    executeToolMock.mockResolvedValue({ id: "1", success: false });
    await expect(createMetaCampaign(create)).rejects.toBeInstanceOf(
      ComposioToolError,
    );
  });

  it.each([
    ["no payload", {}],
    ["null", null],
    ["a success without an id", { success: true }],
    ["an id without success", { id: "1" }],
  ])("raises an invalid response for %s", async (_name, result) => {
    executeToolMock.mockResolvedValue(result);
    await expect(createMetaCampaign(create)).rejects.toThrow(
      /invalid response/,
    );
  });
});

describe("listMetaCampaignDailyMetrics", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    createSessionMock.mockResolvedValue("sess_meta_daily");
  });

  it("queries time_increment=1 over the last 8 complete UTC days and joins daily insights", async () => {
    executeToolMock.mockImplementation(async ({ toolSlug }) => {
      if (toolSlug === "METAADS_LIST_CAMPAIGNS") {
        return {
          data: [
            {
              id: "10",
              name: "Prospecting",
              status: "ACTIVE",
              effective_status: "ACTIVE",
              daily_budget: "3000",
            },
          ],
        };
      }
      return {
        data: [
          {
            campaign_id: "10",
            campaign_name: "Prospecting",
            date_start: "2026-12-13",
            spend: "52.5",
            impressions: "900",
            clicks: "15",
            conversions: [{ value: "2" }],
          },
          {
            campaign_id: "10",
            campaign_name: "Prospecting",
            date_start: "2026-12-12",
            spend: "25.0",
            impressions: "600",
            clicks: "12",
            conversions: "1",
          },
        ],
      };
    });

    const result = await listMetaCampaignDailyMetrics({
      ...input,
      adAccountId: "act_1",
      currency: "USD",
      now: new Date("2026-12-14T10:00:00Z"),
    });

    const insightsCall = executeToolMock.mock.calls.find(
      ([call]) => call.toolSlug === "METAADS_GET_INSIGHTS",
    )?.[0];
    expect(insightsCall?.arguments).toMatchObject({
      object_id: "act_1",
      level: "campaign",
      time_increment: 1,
      time_range: { since: "2026-12-06", until: "2026-12-13" },
    });
    expect(result).toEqual([
      {
        campaignId: "10",
        campaignName: "Prospecting",
        status: "ACTIVE",
        dailyBudget: 30,
        days: [
          {
            date: "2026-12-12",
            spend: 25,
            impressions: 600,
            clicks: 12,
            conversions: 1,
          },
          {
            date: "2026-12-13",
            spend: 52.5,
            impressions: 900,
            clicks: 15,
            conversions: 2,
          },
        ],
      },
    ]);
  });
});
