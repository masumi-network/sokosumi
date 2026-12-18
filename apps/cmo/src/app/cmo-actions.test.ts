import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cmoChatMessage, cmoOverview, cmoStrategy } from "../test-fixtures/cmo";

const startCmoOnboarding = vi.fn();
const listCmoCusos = vi.fn();
const listCmoPlans = vi.fn();
const getCmoOverviewForProject = vi.fn();
const startCmoOverForProject = vi.fn();
const revalidatePath = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`redirect ${to}`);
});
const cookieJar = new Map<string, string>();
const setCookie = vi.fn((name: string, value: string) => {
  cookieJar.set(name, value);
});
const deleteCookie = vi.fn((name: string) => {
  cookieJar.delete(name);
});

/** The …ForProject operations a Cuso action calls, by name. */
const forProject = Object.fromEntries(
  [
    "addCmoTrendSourceForProject",
    "answerCmoBrandBrainQuestionForProject",
    "answerCmoMarketingStrategyQuestionForProject",
    "applyCmoPlanAnswersForProject",
    "approveCmoMarketingStrategyForProject",
    "chooseCmoAdAccountForProject",
    "confirmCmoBrandBrainForProject",
    "connectCmoAdsForProject",
    "manageCmoGoogleAds",
    "connectCmoMeasurementForProject",
    "disconnectCmoSocialConnectionForProject",
    "finalizeCmoAdsForProject",
    "finalizeCmoMeasurementForProject",
    "finalizeCmoSocialConnectionForProject",
    "fixCmoBrandSectionForProject",
    "generateCmoCalendarEntryForProject",
    "getCmoBrandMediaForProject",
    "getCmoCalendarEntryTextForProject",
    "getCmoCalendarForProject",
    "getCmoChatWorkForProject",
    "getCmoOverviewShellForProject",
    "getCmoSeoForProject",
    "getCmoTrendPostForProject",
    "getCmoUpdatesForProject",
    "createCmoStrategyShareForProject",
    "discoverCmoTrendWatchlistForProject",
    "getCmoTrendWatchlistForProject",
    "initiateCmoSocialConnectionForProject",
    "launchCmoSearchAdForProject",
    "listCmoAdCampaignsForProject",
    "listCmoAdChoicesForProject",
    "listCmoTrendBreakoutsForProject",
    "pauseCmoCalendarEntryForProject",
    "refreshCmoTrendsForProject",
    "removeCmoTrendSourceForProject",
    "requestCmoStrategyForProject",
    "restartCmoForProject",
    "retryCmoOnboardingForProject",
    "revertCmoUpdateForProject",
    "setCmoAdBudgetForProject",
    "setCmoAdCampaignStatusForProject",
    "setCmoGoogleAuditAccessForProject",
    "startCmoPlanCheckoutForProject",
    "startCmoTopUpForProject",
    "updateCmoBrandBrainForProject",
  ].map((name) => [name, vi.fn()]),
);

/** The standard chat and bot routes a Cuso action calls, by name. */
const standardRoutes = Object.fromEntries(
  [
    "completeSokoBotIntegrationAuth",
    "getChatsRoomsByIdMessages",
    "postChatsRoomsByIdMessages",
    "postComposioCallbackComplete",
  ].map((name) => [name, vi.fn()]),
);

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/navigation", () => ({ redirect }));

vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({ host: "app.cmo.xyz", "x-forwarded-proto": "https" }),
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined,
    set: setCookie,
    delete: deleteCookie,
  }),
}));

vi.mock("../lib/auth", () => ({
  getAuth: () => ({
    api: { getSession: async () => ({ user: { id: "owner" } }) },
  }),
}));

vi.mock("../lib/core", () => ({
  coreForCurrentUser: async () => ({
    client: {},
    headers: { authorization: "Bearer t" },
  }),
}));

vi.mock("@sokosumi/core-client", () => ({
  listCmoPlans,
  startCmoOnboarding,
  listCmoCusos,
  getCmoOverviewForProject,
  startCmoOverForProject,
  ...forProject,
  ...standardRoutes,
}));

const {
  addTrendSource,
  adminRestartCmo,
  answerBrandQuestion,
  answerPlanQuestion,
  applyPlanAnswers,
  approveBrandBrain,
  approveStrategy,
  chooseAdAccount,
  connectAds,
  managedGoogleAds,
  connectMeasurement,
  finalizeAds,
  finalizeMeasurement,
  launchAd,
  loadAdCampaigns,
  loadAdChoices,
  loadApp,
  loadCommercial,
  retryCommercial,
  loadMessages,
  loadPieceText,
  loadState,
  discoverTrendWatchlist,
  loadTrendBreakouts,
  loadTrendPost,
  loadTrendWatchlist,
  pauseEntry,
  refreshTrends,
  shareStrategy,
  removeTrendSource,
  requestStrategy,
  retryLearning,
  revertUpdate,
  saveBrandBrain,
  sendMessage,
  setAdBudget,
  setAdCampaignStatus,
  setAuditAccess,
  connectChannel,
  connectSetupChannel,
  disconnectChannel,
  finalizeChannel,
  finishAccounts,
  fixBrandSection,
  loadCusos,
  loadOverview,
  onboard,
  skipBrandQuestions,
  skippedSteps,
  startOver,
  loadPlans,
  startPlanCheckout,
  startTopUp,
} = await import("./cmo-actions");

const cmoBrandBrain = cmoOverview().brandBrain;
if (!cmoBrandBrain) throw new Error("The fixture has a Brand Brain");

const EMPTY = { attempt: 0, websiteUrl: "", errors: {} };

function form(websiteUrl: string, organizationId?: string) {
  const data = new FormData();
  data.set("websiteUrl", websiteUrl);
  if (organizationId !== undefined) data.set("organizationId", organizationId);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  cookieJar.clear();
  startCmoOnboarding.mockResolvedValue({
    data: { data: { projectId: "project-9" } },
    error: undefined,
  });
});

describe("onboard", () => {
  it("hires Cuso into a new organization with only the website, normalized", async () => {
    await expect(onboard(EMPTY, form("acme.io", ""))).rejects.toThrow(
      "redirect",
    );

    expect(startCmoOnboarding).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { websiteUrl: "https://acme.io/" },
      }),
    );
  });

  it("cancels a pending approval from another tab on withdrawal", async () => {
    cookieJar.set("cmo-audit-project-9", "pending");
    forProject.setCmoGoogleAuditAccessForProject!.mockResolvedValue({
      data: { data: { access: "public" } },
    });
    expect(await setAuditAccess("project-9", "public")).toBeNull();
    expect(cookieJar.has("cmo-audit-project-9")).toBe(false);
  });

  it.each([
    {
      chosen: ["google_analytics", "google_search_console"],
      active: false,
      next: "google_analytics",
      pair: true,
    },
    {
      chosen: ["google_analytics", "google_search_console"],
      active: true,
      next: "google_search_console",
      pair: false,
    },
    { chosen: ["google_analytics"], active: true, next: null, pair: false },
    {
      chosen: ["google_search_console"],
      active: false,
      next: "google_search_console",
      pair: false,
    },
    {
      chosen: ["google_analytics"],
      active: false,
      next: "google_analytics",
      pair: false,
    },
  ])(
    "connects only missing selected accounts after hiring ($chosen, active $active)",
    async ({ chosen, active, next, pair }) => {
      const data = form("acme.io");
      for (const id of chosen) data.append("setupGoogle", id);
      const overview = cmoOverview();
      overview.projectId = "project-9";
      if (!active)
        overview.measurement = overview.measurement.map((source) => ({
          ...source,
          status: "none",
        }));
      startCmoOnboarding.mockResolvedValueOnce({ data: { data: overview } });
      const connect = forProject.connectCmoMeasurementForProject;
      connect.mockResolvedValue({
        data: { data: { redirectUrl: "https://connect.example/approved" } },
      });
      await expect(onboard(EMPTY, data)).rejects.toThrow(
        next
          ? "redirect https://connect.example/approved"
          : "redirect /?project=project-9",
      );
      if (!next) {
        expect(connect).not.toHaveBeenCalled();
        return;
      }
      const request = connect.mock.calls[0][0];
      expect(request.path).toEqual({ projectId: "project-9", provider: next });
      const url = new URL(request.body.returnUrl);
      expect(url.searchParams.get("from")).toBe("research");
      expect(url.searchParams.has("pair")).toBe(pair);
      const hasSearch = chosen.includes("google_search_console");
      expect(url.searchParams.has("audit")).toBe(hasSearch);
      if (hasSearch) {
        expect(JSON.parse(cookieJar.get("cmo-audit-project-9")!)).toMatchObject(
          {
            nonce: url.searchParams.get("audit"),
            access: chosen.includes("google_analytics")
              ? "both"
              : "search_console",
            user: "owner",
          },
        );
      }
      if (pair)
        expect(cookieJar.get("cmo-google-pair-project-9")).toBe(
          url.searchParams.get("pair"),
        );
    },
  );

  it("skips Google even when both services are checked", async () => {
    const data = form("acme.io");
    data.append("setupGoogle", "google_analytics");
    data.append("setupGoogle", "google_search_console");
    data.set("skipGoogle", "yes");
    await expect(onboard(EMPTY, data)).rejects.toThrow(
      "redirect /?project=project-9",
    );
    expect(forProject.connectCmoMeasurementForProject).not.toHaveBeenCalled();
    expect(forProject.setCmoGoogleAuditAccessForProject).not.toHaveBeenCalled();
    expect(cookieJar.has("cmo-audit-project-9")).toBe(false);
  });

  it("keeps the hired project when starting a connection fails", async () => {
    const data = form("acme.io");
    data.append("setupGoogle", "google_search_console");
    startCmoOnboarding.mockResolvedValueOnce({
      data: { data: { ...cmoOverview(), projectId: "project-9" } },
    });
    forProject.connectCmoMeasurementForProject.mockRejectedValueOnce(
      new Error("offline"),
    );
    await expect(onboard(EMPTY, data)).rejects.toThrow(
      "redirect /?project=project-9&from=research&measure=failed&retry=google_search_console",
    );
  });

  it("hires a test copy of the Cuso the hire form names", async () => {
    const data = form("acme.io");
    data.set("testCopyOf", "project-source");
    await expect(onboard(EMPTY, data)).rejects.toThrow("redirect");

    expect(startCmoOnboarding).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          websiteUrl: "https://acme.io/",
          testCopyOfProjectId: "project-source",
        },
      }),
    );
  });

  it("hires Cuso into the organization the person chose", async () => {
    await expect(onboard(EMPTY, form("acme.io", "org-team"))).rejects.toThrow(
      "redirect",
    );

    expect(startCmoOnboarding).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { websiteUrl: "https://acme.io/", organizationId: "org-team" },
      }),
    );
  });

  it("opens the hired Cuso and remembers him on this device", async () => {
    await expect(onboard(EMPTY, form("acme.io"))).rejects.toThrow(
      "redirect /?project=project-9",
    );
    expect(setCookie).toHaveBeenCalledWith(
      "cmo-last-cuso",
      "project-9",
      expect.objectContaining({ httpOnly: true, maxAge: 60 * 60 * 24 * 365 }),
    );
  });

  it("keeps what was typed and names the website when it is not one", async () => {
    const state = await onboard(EMPTY, form("not a site"));

    expect(startCmoOnboarding).not.toHaveBeenCalled();
    expect(state).toEqual({
      attempt: 1,
      websiteUrl: "not a site",
      setupGoogle: [],
      organizationId: "",
      errors: { websiteUrl: "Enter a website, like acme.com." },
    });
  });

  it("links to the unpaid Cuso when Core refuses a second unpaid hire", async () => {
    startCmoOnboarding.mockResolvedValue({
      error: {
        message: "Your Cuso for old.io is not subscribed yet.",
        kind: "cmo_unpaid_cuso",
        unpaidCuso: {
          projectId: "0196a000-0000-7000-8000-000000000001",
          businessName: "old.io",
        },
      },
    });
    const state = await onboard(EMPTY, form("acme.io", "org-team"));
    expect(state.errors.form).toContain("old.io");
    expect(state.unpaidCuso).toEqual({
      href: "/?project=0196a000-0000-7000-8000-000000000001",
      businessName: "old.io",
    });
    // The choice stays for the next try.
    expect(state.organizationId).toBe("org-team");
  });

  it.each([
    ["cmo_hire_not_allowed", "invite-only"],
    ["organization_seat_required", "Seat"],
    ["organization_limit_reached", "organization limit"],
    ["organization_membership_required", "no longer a member"],
    ["cmo_test_copy_source_not_hired", "no Cuso to copy at this link"],
    ["cmo_test_copy_other_organization", "same organization"],
    ["cmo_test_copy_of_test_copy", "already a test copy"],
    ["cmo_test_copy_not_allowed", "owner or admin"],
  ])("names the reason when Core refuses with %s", async (kind, words) => {
    startCmoOnboarding.mockResolvedValue({
      error: { message: "Forbidden", kind },
    });
    const state = await onboard(EMPTY, form("acme.io", "org-team"));
    expect(state.errors.form).toContain(words);
    expect(state.unpaidCuso).toBeUndefined();
  });

  it("says so when Core refuses for another reason, keeping the answers", async () => {
    startCmoOnboarding.mockResolvedValue({ error: { message: "nope" } });

    const state = await onboard(EMPTY, form("acme.io"));

    expect(state.errors).toEqual({ form: "That did not work. Try again." });
    expect(state.websiteUrl).toBe("acme.io");
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe("loadCusos", () => {
  it("lists the person's Cusos as Core orders them", async () => {
    listCmoCusos.mockResolvedValue({
      data: {
        data: {
          cusos: [{ projectId: "project-2" }, { projectId: "project-1" }],
          mayHire: false,
        },
      },
      response: { status: 200 },
    });
    expect(await loadCusos()).toEqual({
      cusos: [{ projectId: "project-2" }, { projectId: "project-1" }],
      mayHire: false,
    });
  });

  it("fails when Core cannot list them", async () => {
    listCmoCusos.mockResolvedValue({ response: { status: 500 } });
    await expect(loadCusos()).rejects.toThrow();
  });
});

describe("social accounts", () => {
  // CMO's own route names Cuso's Project; no workspace header.
  const projectCall = {
    path: { projectId: "project-1" },
    headers: { authorization: "Bearer t" },
  };

  beforeEach(() => {
    getCmoOverviewForProject.mockResolvedValue({
      data: { data: { projectId: "project-1", organizationSlug: "acme" } },
      response: { status: 200 },
    });
  });

  it("connects through Cuso's Project and comes back to CMO", async () => {
    forProject.initiateCmoSocialConnectionForProject.mockResolvedValue({
      data: { data: { redirectUrl: "https://connect.example/x" } },
    });

    expect(await connectChannel("project-1", "x")).toEqual({
      url: "https://connect.example/x",
      error: null,
    });
    expect(
      forProject.initiateCmoSocialConnectionForProject,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        ...projectCall,
        body: {
          action: "connect",
          provider: "x",
          callbackUrl:
            "https://app.cmo.xyz/connect/callback?from=app&project=project-1",
        },
      }),
    );
  });

  it("brings a connect on the Accounts step back to it", async () => {
    forProject.initiateCmoSocialConnectionForProject.mockResolvedValue({
      data: { data: { redirectUrl: "https://connect.example/x" } },
    });

    await connectSetupChannel("project-1", "x");
    expect(
      forProject.initiateCmoSocialConnectionForProject,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          callbackUrl:
            "https://app.cmo.xyz/connect/callback?from=onboarding&project=project-1",
        }),
      }),
    );
  });

  it("disconnects a social account on Cuso's Project and refreshes the overview", async () => {
    const refreshed = cmoOverview({
      projectId: "project-1",
      channels: [
        {
          id: "conn-1",
          provider: "x",
          handle: "@acme",
          displayName: null,
          status: "DISCONNECTED",
          personalProfile: false,
        },
      ],
    });
    forProject.disconnectCmoSocialConnectionForProject.mockResolvedValue({
      data: {
        data: {
          id: "conn-1",
          provider: "X",
          status: "DISCONNECTED",
        },
      },
    });
    getCmoOverviewForProject.mockResolvedValue({
      data: { data: refreshed },
      response: { status: 200 },
    });

    const result = await disconnectChannel("project-1", "conn-1");
    expect(
      forProject.disconnectCmoSocialConnectionForProject,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { projectId: "project-1", connectionId: "conn-1" },
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(result).toEqual({ overview: refreshed, error: null });
  });

  it("returns Core's refusal when disconnecting a social account fails", async () => {
    forProject.disconnectCmoSocialConnectionForProject.mockResolvedValue({
      data: undefined,
      error: { message: "Social connection not found" },
    });

    expect(await disconnectChannel("project-1", "conn-missing")).toEqual({
      overview: null,
      error: "Social connection not found",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("surfaces a clear error when the post-disconnect overview refresh fails", async () => {
    forProject.disconnectCmoSocialConnectionForProject.mockResolvedValue({
      data: {
        data: {
          id: "conn-1",
          provider: "X",
          status: "DISCONNECTED",
        },
      },
    });
    getCmoOverviewForProject.mockResolvedValue({
      data: undefined,
      response: { status: 500 },
    });

    expect(await disconnectChannel("project-1", "conn-1")).toEqual({
      overview: null,
      error: "Could not refresh your accounts. Reload to check the status.",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("finishes the connection on Cuso's Project", async () => {
    forProject.finalizeCmoSocialConnectionForProject.mockResolvedValue({
      data: { data: { state: "connected", choices: [] } },
    });

    expect(
      await finalizeChannel("project-1", { connectionId: "ca_1" }),
    ).toEqual({ state: "connected" });
    expect(
      forProject.finalizeCmoSocialConnectionForProject,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        ...projectCall,
        body: { connectionId: "ca_1" },
      }),
    );
  });

  it("hands back the accounts to pick from, then sends the pick with the sign-in", async () => {
    const choices = [
      {
        id: "choice-page",
        name: "Acme",
        handle: "acme",
        kind: "page",
      },
    ];
    forProject.finalizeCmoSocialConnectionForProject.mockResolvedValue({
      data: { data: { state: "choose", choices } },
    });
    const signIn = {
      connectionId: "zernio:profile",
      callbackProof: "proof",
      zernioConnectionId: "conn_1",
    };
    expect(await finalizeChannel("project-1", signIn)).toEqual({
      state: "choose",
      choices,
    });
    await finalizeChannel("project-1", signIn, "choice-page");
    expect(
      forProject.finalizeCmoSocialConnectionForProject,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: { ...signIn, accountChoiceId: "choice-page" },
      }),
    );
  });

  it("names why a connection kept no account", async () => {
    forProject.finalizeCmoSocialConnectionForProject.mockResolvedValue({
      error: { kind: "social_facebook_page_required", message: "No Page" },
    });
    expect(
      await finalizeChannel("project-1", { connectionId: "ca_1" }),
    ).toEqual({ state: "failed", reason: "no_page" });
    forProject.finalizeCmoSocialConnectionForProject.mockResolvedValue({
      error: { message: "Nope" },
    });
    expect(
      await finalizeChannel("project-1", { connectionId: "ca_1" }),
    ).toEqual({ state: "failed", reason: "failed" });
  });
});

describe("brand fixes", () => {
  it("sends a fix to its section", async () => {
    forProject.fixCmoBrandSectionForProject?.mockResolvedValue({
      error: undefined,
    });
    expect(await fixBrandSection("project-2", "offer", "From $19")).toBeNull();
    expect(forProject.fixCmoBrandSectionForProject).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { projectId: "project-2" },
        body: { section: "offer", note: "From $19" },
      }),
    );
  });

  it("passes Core's refusal on", async () => {
    forProject.fixCmoBrandSectionForProject?.mockResolvedValue({
      error: { message: "You're out of credits." },
    });
    expect(await fixBrandSection("project-2", "offer", "From $19")).toBe(
      "You're out of credits.",
    );
  });
});

describe("skipped hiring steps", () => {
  beforeEach(() => {
    const overview = {
      data: {
        data: {
          projectId: "project-1",
          onboardingStep: "accounts",
          billing: { hasTesterCredits: false, status: null },
        },
      },
      response: { status: 200 },
    };
    getCmoOverviewForProject.mockResolvedValue(overview);
  });

  it("resumes on Core's step without CMO's cookie", async () => {
    expect((await loadOverview("project-1"))?.onboardingStep).toBe("accounts");
  });

  it("resumes past the steps CMO's cookie skipped for this Cuso", async () => {
    cookieJar.set("cmo-skipped-project-1", "accounts");
    // Core reaches the accounts only after the checkout (ADR 0068): done.
    expect((await loadOverview("project-1"))?.onboardingStep).toBe("done");
    // Another Cuso's choices do not count.
    cookieJar.clear();
    cookieJar.set("cmo-skipped-project-2", "accounts");
    expect((await loadOverview("project-1"))?.onboardingStep).toBe("accounts");
  });

  it("moves on from the accounts step, kept in an httpOnly cookie", async () => {
    await finishAccounts("project-1").catch(() => undefined);
    expect(redirect).toHaveBeenCalledWith("/?project=project-1");
    expect(setCookie).toHaveBeenCalledWith(
      "cmo-skipped-project-1",
      "accounts",
      expect.objectContaining({ httpOnly: true, maxAge: 60 * 60 * 24 * 365 }),
    );
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });
});

describe("skipped brand questions", () => {
  beforeEach(() => {
    getCmoOverviewForProject.mockResolvedValue({
      data: { data: { projectId: "project-1", onboardingStep: "brandBrain" } },
      response: { status: 200 },
    });
  });

  it("keeps the skip in the cookie beside the accounts, without moving Core's step", async () => {
    cookieJar.set("cmo-skipped-project-1", "accounts");
    const overview = await skipBrandQuestions("project-1");
    expect(overview.onboardingStep).toBe("brandBrain");
    expect(setCookie).toHaveBeenCalledWith(
      "cmo-skipped-project-1",
      "accounts,questions",
      expect.objectContaining({ httpOnly: true }),
    );
    cookieJar.set("cmo-skipped-project-1", "accounts,questions");
    expect(await skippedSteps("project-1")).toEqual(["accounts", "questions"]);
  });
});

describe("start over", () => {
  it("archives the Cuso on screen, then opens the hire form", async () => {
    startCmoOverForProject.mockResolvedValue({
      data: { data: { startedOver: true } },
    });
    listCmoCusos.mockResolvedValue({
      data: { data: { cusos: [], mayHire: true } },
    });
    await expect(startOver("project-2")).rejects.toThrow("redirect /");
    expect(redirect).toHaveBeenCalledWith("/?hire=1");
    expect(startCmoOverForProject).toHaveBeenCalledWith(
      expect.objectContaining({ path: { projectId: "project-2" } }),
    );
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("opens the Cusos left instead for a person who may not hire", async () => {
    startCmoOverForProject.mockResolvedValue({
      data: { data: { startedOver: true } },
    });
    listCmoCusos.mockResolvedValue({
      data: { data: { cusos: [], mayHire: false } },
    });
    // The picker shows the invite-only page when none are left.
    await expect(startOver("project-2")).rejects.toThrow("redirect /");
    expect(redirect).toHaveBeenCalledWith("/?cusos=1");
  });

  it("says why when Core refuses", async () => {
    startCmoOverForProject.mockResolvedValue({
      error: { message: "Only an organization owner or admin can archive" },
    });
    expect(await startOver("project-2")).toBe(
      "Only an organization owner or admin can archive",
    );
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe("adminRestartCmo", () => {
  it("calls restartCmoForProject, clears skipped-steps cookie, revalidates, and redirects to the same project", async () => {
    cookieJar.set("cmo-skipped-project-2", "questions,accounts");
    forProject.restartCmoForProject.mockResolvedValue({
      data: { data: { restarted: true, turnId: "turn-fresh-1" } },
    });

    await expect(adminRestartCmo("project-2")).rejects.toThrow(
      "redirect /?project=project-2",
    );

    expect(forProject.restartCmoForProject).toHaveBeenCalledWith(
      expect.objectContaining({ path: { projectId: "project-2" } }),
    );
    expect(deleteCookie).toHaveBeenCalledWith("cmo-skipped-project-2");
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(redirect).toHaveBeenCalledWith("/?project=project-2");
  });

  it("returns the error message and does not redirect when Core refuses", async () => {
    forProject.restartCmoForProject.mockResolvedValue({
      error: { message: "Admin access required" },
    });

    expect(await adminRestartCmo("project-2")).toBe("Admin access required");
    expect(deleteCookie).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe("the app's poll", () => {
  const month = cmoOverview({ approvedStrategy: cmoStrategy });
  const shellOf = (
    calendarRevision: string,
    updatesRevision = "u1",
    overrides: Partial<typeof month> = {},
  ) => {
    const {
      strategy: _s,
      approvedStrategy: _a,
      strategyShort: _ss,
      strategyCalendarIncomplete: _sci,
      media: _m,
      postRevisions: _pr,
      strategyVersions: _sv,
      updates: _u,
      brandBrain: _bb,
      brandMedia: _bm,
      upNext: _un,
      production: _p,
      ...rest
    } = { ...month, ...overrides };
    return { ...rest, calendarRevision, updatesRevision };
  };
  const calendarOf = (
    calendarRevision: string,
    approvedStrategy = cmoStrategy,
  ) => ({
    strategy: cmoStrategy,
    approvedStrategy,
    strategyShort: null,
    strategyCalendarIncomplete: false,
    strategyVersion: month.strategyVersion,
    strategyVersions: month.strategyVersions,
    media: month.media,
    postRevisions: month.postRevisions,
    production: month.production,
    upNext: month.upNext,
    calendarRevision,
  });

  beforeEach(() => {
    forProject.getCmoOverviewShellForProject.mockResolvedValue({
      data: { data: shellOf("cal-r1", "upd-r1") },
      response: { status: 200 },
    });
    forProject.getCmoCalendarForProject.mockResolvedValue({
      data: { data: calendarOf("cal-r1") },
      response: { status: 200 },
    });
    forProject.getCmoUpdatesForProject.mockResolvedValue({
      data: {
        data: { updates: [], nextCursor: null, updatesRevision: "upd-r1" },
      },
      response: { status: 200 },
    });
    forProject.getCmoChatWorkForProject.mockResolvedValue({
      data: { data: { items: [] } },
      response: { status: 200 },
    });
    standardRoutes.getChatsRoomsByIdMessages.mockResolvedValue({
      data: { data: [] },
    });
  });

  it("polls /shell and skips /calendar while calendarRevision is unchanged", async () => {
    const first = await loadApp("project-1");
    expect(forProject.getCmoChatWorkForProject).toHaveBeenCalledWith(
      expect.objectContaining({ query: { projection: "slim" } }),
    );
    expect(forProject.getCmoOverviewShellForProject).toHaveBeenCalledTimes(1);
    expect(forProject.getCmoCalendarForProject).toHaveBeenCalledTimes(1);
    expect(getCmoOverviewForProject).not.toHaveBeenCalled();
    expect(first.overview?.monthRevision).toBe("cal-r1");
    expect(first.overview?.approvedStrategy).toEqual(cmoStrategy);

    const again = await loadApp("project-1", {
      view: "calendar",
      calendarRevision: "cal-r1",
      updatesRevision: "upd-r1",
    });

    expect(forProject.getCmoCalendarForProject).toHaveBeenCalledTimes(1);
    expect(again.overview?.monthRevision).toBe("cal-r1");
    expect(again.overview?.businessName).toBe("Acme");
    expect(JSON.stringify(again)).not.toContain('"calendar"');
  });

  it("fetches /calendar again once calendarRevision changes", async () => {
    const first = await loadApp("project-1");
    const rewritten = {
      ...cmoStrategy,
      calendar: cmoStrategy.calendar.map((entry) => ({
        ...entry,
        status: "scheduled" as const,
      })),
    };
    forProject.getCmoOverviewShellForProject.mockResolvedValue({
      data: { data: shellOf("cal-r2", "upd-r1") },
      response: { status: 200 },
    });
    forProject.getCmoCalendarForProject.mockResolvedValue({
      data: { data: calendarOf("cal-r2", rewritten) },
      response: { status: 200 },
    });

    const next = await loadApp("project-1", first.overview?.monthRevision);

    expect(next.overview?.approvedStrategy).toEqual(rewritten);
    expect(next.overview?.monthRevision).toBe("cal-r2");
  });

  it("skips chat-work, messages, and updates when polling off the chat tab", async () => {
    const polled = await loadApp("project-1", {
      view: "today",
      calendarRevision: "cal-r1",
      updatesRevision: "upd-r1",
    });

    expect(forProject.getCmoOverviewShellForProject).toHaveBeenCalledTimes(1);
    expect(forProject.getCmoChatWorkForProject).not.toHaveBeenCalled();
    expect(forProject.getCmoCalendarForProject).not.toHaveBeenCalled();
    expect(forProject.getCmoUpdatesForProject).not.toHaveBeenCalled();
    expect(standardRoutes.getChatsRoomsByIdMessages).not.toHaveBeenCalled();
    expect(polled.messages).toBeUndefined();
    expect(polled.work).toBeUndefined();
  });

  it("falls back to legacy overview when /shell returns 404 on old Core", async () => {
    forProject.getCmoOverviewShellForProject.mockResolvedValueOnce({
      data: undefined,
      response: { status: 404 },
    });
    getCmoOverviewForProject.mockResolvedValueOnce({
      data: { data: month },
      response: { status: 200 },
    });

    const polled = await loadApp("project-1", { view: "chat" });
    expect(getCmoOverviewForProject).toHaveBeenCalledTimes(1);
    expect(polled.overview?.businessName).toBe("Acme");
    expect(polled.overview?.approvedStrategy).toEqual(cmoStrategy);
  });

  it("does not advance updatesRevision on off-tab polls so switching to chat/results fetches new reports (limit 60)", async () => {
    forProject.getCmoOverviewShellForProject.mockResolvedValue({
      data: { data: shellOf("cal-r1", "upd-r2") },
      response: { status: 200 },
    });

    const offTab = await loadApp("project-1", {
      view: "today",
      calendarRevision: "cal-r1",
      updatesRevision: "upd-r1",
    });
    expect(forProject.getCmoUpdatesForProject).not.toHaveBeenCalled();
    // Must keep upd-r1, NOT advance to shell's upd-r2.
    expect(offTab.overview?.updatesRevision).toBe("upd-r1");

    forProject.getCmoUpdatesForProject.mockResolvedValueOnce({
      data: {
        data: { updates: [], nextCursor: null, updatesRevision: "upd-r2" },
      },
      response: { status: 200 },
    });
    const onChat = await loadApp("project-1", {
      view: "chat",
      calendarRevision: offTab.overview?.monthRevision,
      updatesRevision: offTab.overview?.updatesRevision,
    });
    expect(forProject.getCmoUpdatesForProject).toHaveBeenCalledWith(
      expect.objectContaining({ query: { limit: 60 } }),
    );
    expect(onChat.overview?.updatesRevision).toBe("upd-r2");
  });

  it("does not advance revisions when /calendar or /updates fails so the next poll retries", async () => {
    forProject.getCmoOverviewShellForProject.mockResolvedValue({
      data: { data: shellOf("cal-r2", "upd-r2") },
      response: { status: 200 },
    });
    forProject.getCmoCalendarForProject.mockRejectedValueOnce(
      new Error("network"),
    );
    forProject.getCmoUpdatesForProject.mockRejectedValueOnce(
      new Error("network"),
    );

    const failed = await loadApp("project-1", {
      view: "chat",
      calendarRevision: "cal-r1",
      updatesRevision: "upd-r1",
    });
    expect(failed.overview?.monthRevision).toBe("cal-r1");
    expect(failed.overview?.calendarRevision).toBe("cal-r1");
    expect(failed.overview?.updatesRevision).toBe("upd-r1");

    forProject.getCmoCalendarForProject.mockResolvedValueOnce({
      data: { data: calendarOf("cal-r2") },
      response: { status: 200 },
    });
    forProject.getCmoUpdatesForProject.mockResolvedValueOnce({
      data: {
        data: { updates: [], nextCursor: null, updatesRevision: "upd-r2" },
      },
      response: { status: 200 },
    });

    const retried = await loadApp("project-1", {
      view: "chat",
      calendarRevision: failed.overview?.monthRevision,
      updatesRevision: failed.overview?.updatesRevision,
    });
    expect(retried.overview?.monthRevision).toBe("cal-r2");
    expect(retried.overview?.updatesRevision).toBe("upd-r2");
  });
});

describe("the Cuso on screen", () => {
  // The person also works with project-1 in acme; the page shows project-2.
  const onScreen = {
    projectId: "project-2",
    organizationSlug: "beta",
    sokoBotId: "bot-2",
    roomId: "room-2",
    strategyVersion: { id: "strategy-2" },
  };
  const inBeta = {
    headers: { authorization: "Bearer t", "x-organization-slug": "beta" },
  };

  beforeEach(() => {
    getCmoOverviewForProject.mockImplementation(async ({ path }) => ({
      data: { data: { ...onScreen, projectId: path.projectId } },
      response: { status: 200 },
    }));
    for (const route of [
      ...Object.values(forProject),
      ...Object.values(standardRoutes),
    ]) {
      route.mockResolvedValue({
        data: { data: { ...onScreen, redirectUrl: "https://p.example" } },
      });
    }
  });

  afterEach(() => {
    // Every action reads the Cuso on screen.
    for (const call of getCmoOverviewForProject.mock.calls) {
      expect(call[0].path).toEqual({ projectId: "project-2" });
    }
  });

  const brief = { questionId: "q1", answer: "yes" as const };
  const cmoRoutes: [string, () => Promise<unknown>, string, object?][] = [
    [
      "requestStrategy",
      () => requestStrategy("project-2", "more"),
      "requestCmoStrategyForProject",
    ],
    [
      "setAdBudget",
      () => setAdBudget("project-2", 500, "EUR"),
      "setCmoAdBudgetForProject",
    ],
    [
      "applyPlanAnswers",
      () => applyPlanAnswers("project-2"),
      "applyCmoPlanAnswersForProject",
    ],
    [
      "retryLearning",
      () => retryLearning("project-2"),
      "retryCmoOnboardingForProject",
    ],
    [
      "pauseEntry",
      () => pauseEntry("project-2", "e1"),
      "pauseCmoCalendarEntryForProject",
      { id: "e1" },
    ],
    [
      "loadPieceText",
      () => loadPieceText("project-2", "e1"),
      "getCmoCalendarEntryTextForProject",
      { id: "e1" },
    ],
    [
      "revertUpdate",
      () => revertUpdate("project-2", "u1"),
      "revertCmoUpdateForProject",
      { id: "u1" },
    ],
    [
      "connectAds",
      () => connectAds("project-2", "meta_ads", "app"),
      "connectCmoAdsForProject",
      { provider: "meta_ads" },
    ],
    [
      "managedGoogleAds",
      () => managedGoogleAds("project-2", { action: "refresh" }),
      "manageCmoGoogleAds",
    ],
    [
      "finalizeAds",
      () => finalizeAds("project-2", "ca_1", null),
      "finalizeCmoAdsForProject",
    ],
    [
      "loadAdChoices",
      () => loadAdChoices("project-2", "ad-1"),
      "listCmoAdChoicesForProject",
      { adConnectionId: "ad-1" },
    ],
    [
      "chooseAdAccount",
      () => chooseAdAccount("project-2", "ad-1", "123"),
      "chooseCmoAdAccountForProject",
    ],
    [
      "loadAdCampaigns",
      () => loadAdCampaigns("project-2", "LAST_7_DAYS"),
      "listCmoAdCampaignsForProject",
    ],
    [
      "launchAd",
      () => launchAd("project-2", "e1"),
      "launchCmoSearchAdForProject",
    ],
    [
      "setAdCampaignStatus",
      () =>
        setAdCampaignStatus("project-2", {
          accountId: "a",
          campaignId: "c",
          status: "PAUSED",
        }),
      "setCmoAdCampaignStatusForProject",
    ],
    [
      "connectMeasurement",
      () => connectMeasurement("project-2", "shopify", "app"),
      "connectCmoMeasurementForProject",
      { provider: "shopify" },
    ],
    [
      "finalizeMeasurement",
      () => finalizeMeasurement("project-2", "shopify", null),
      "finalizeCmoMeasurementForProject",
      { provider: "shopify" },
    ],
    [
      "approveStrategy",
      () => approveStrategy("project-2"),
      "approveCmoMarketingStrategyForProject",
      { strategyId: "strategy-2" },
    ],
    [
      "approveStrategy with a version",
      () => approveStrategy("project-2", "strategy-1"),
      "approveCmoMarketingStrategyForProject",
      { strategyId: "strategy-1" },
    ],
    [
      "approveBrandBrain",
      () => approveBrandBrain("project-2"),
      "confirmCmoBrandBrainForProject",
    ],
    [
      "answerBrandQuestion",
      () => answerBrandQuestion("project-2", brief),
      "answerCmoBrandBrainQuestionForProject",
    ],
    [
      "answerPlanQuestion",
      () => answerPlanQuestion("project-2", brief),
      "answerCmoMarketingStrategyQuestionForProject",
      { strategyId: "strategy-2" },
    ],
    [
      "saveBrandBrain",
      () => saveBrandBrain("project-2", cmoBrandBrain),
      "updateCmoBrandBrainForProject",
    ],
  ];

  it.each(cmoRoutes)(
    "%s acts on the Project on screen",
    async (_name, act, route, path = {}) => {
      await act();
      expect(forProject[route]).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: { authorization: "Bearer t" },
          path: { projectId: "project-2", ...path },
        }),
      );
    },
  );

  it("reads and writes the chat of the Cuso on screen", async () => {
    const chatInBeta = {
      headers: { authorization: "Bearer t", "X-Organization-Slug": "beta" },
    };
    const {
      strategy: _s,
      approvedStrategy: _a,
      strategyShort: _ss,
      strategyCalendarIncomplete: _sci,
      media: _m,
      postRevisions: _pr,
      strategyVersions: _sv,
      updates: _u,
      brandBrain: _bb,
      brandMedia: _bm,
      upNext: _un,
      production: _p,
      ...betaShell
    } = { ...cmoOverview(), ...onScreen };
    forProject.getCmoOverviewShellForProject.mockResolvedValue({
      data: {
        data: { ...betaShell, calendarRevision: "c-2", updatesRevision: "u-2" },
      },
      response: { status: 200 },
    });
    forProject.getCmoCalendarForProject.mockResolvedValue({
      data: {
        data: {
          strategy: null,
          approvedStrategy: null,
          strategyShort: null,
          strategyVersion: null,
          strategyVersions: [],
          media: [],
          postRevisions: {},
          production: cmoOverview().production,
          upNext: [],
          calendarRevision: "c-2",
        },
      },
      response: { status: 200 },
    });
    forProject.getCmoUpdatesForProject.mockResolvedValue({
      data: { data: { updates: [], nextCursor: null, updatesRevision: "u-2" } },
      response: { status: 200 },
    });
    forProject.getCmoChatWorkForProject.mockResolvedValue({
      data: { data: { items: [] } },
      response: { status: 200 },
    });
    standardRoutes.getChatsRoomsByIdMessages.mockResolvedValue({
      data: { data: [] },
    });
    await loadState("project-2");
    await loadMessages("project-2");
    const app = await loadApp("project-2");
    expect(app).toMatchObject({ messages: [], work: [] });
    expect(app.overview?.roomId).toBe("room-2");
    expect(standardRoutes.getChatsRoomsByIdMessages).toHaveBeenCalledTimes(3);
    expect(standardRoutes.getChatsRoomsByIdMessages).toHaveBeenCalledWith(
      expect.objectContaining({ ...chatInBeta, path: { id: "room-2" } }),
    );
  });

  it("sends to the room the page names, without reading the Cuso again, and hands back the stored message", async () => {
    standardRoutes.postChatsRoomsByIdMessages.mockResolvedValue({
      data: {
        data: cmoChatMessage({
          id: "sent-1",
          roomId: "room-2",
          content: "hi",
          sender: {
            type: "user",
            user: {
              id: "u1",
              name: "Ada",
              email: "ada@acme.io",
              image: null,
              presence: "online",
            },
          },
        }),
      },
    });
    const sent = await sendMessage(
      "project-2",
      { roomId: "room-2", sokoBotId: "bot-2", organizationSlug: "beta" },
      "  hi ",
    );
    expect(getCmoOverviewForProject).not.toHaveBeenCalled();
    expect(standardRoutes.postChatsRoomsByIdMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { authorization: "Bearer t", "X-Organization-Slug": "beta" },
        path: { id: "room-2" },
        body: { content: "hi", mentionedSokoBotIds: ["bot-2"] },
      }),
    );
    expect(sent).toMatchObject({
      id: "sent-1",
      fromCuso: false,
      content: "hi",
    });
  });

  it("sends the page the owner wrote from with the message", async () => {
    standardRoutes.postChatsRoomsByIdMessages.mockResolvedValue({
      error: { message: "Forbidden" },
    });
    const page = {
      title: "Calendar",
      path: "/calendar",
      summary: "the month's posts by day.",
    };
    await sendMessage(
      "project-2",
      { roomId: "room-2", sokoBotId: "bot-2", organizationSlug: "beta" },
      "move this",
      page,
    ).catch(() => null);
    expect(standardRoutes.postChatsRoomsByIdMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          content: "move this",
          mentionedSokoBotIds: ["bot-2"],
          pageContext: page,
        },
      }),
    );
  });

  it("refuses a send Core turned down, so the words go back to the box", async () => {
    standardRoutes.postChatsRoomsByIdMessages.mockResolvedValue({
      error: { message: "Forbidden" },
    });
    await expect(
      sendMessage(
        "project-2",
        { roomId: "room-2", sokoBotId: "bot-2", organizationSlug: "beta" },
        "hi",
      ),
    ).rejects.toThrow("Could not send the message");
  });

  it("finishes a measurement session on the bot of the Cuso on screen", async () => {
    await finalizeMeasurement("project-2", "shopify", "s_1");
    expect(standardRoutes.completeSokoBotIntegrationAuth).toHaveBeenCalledWith(
      expect.objectContaining({ ...inBeta, path: { sokoBotId: "bot-2" } }),
    );
  });

  it("connects and finishes a network on the Project on screen", async () => {
    forProject.initiateCmoSocialConnectionForProject.mockResolvedValue({
      data: { data: { redirectUrl: "https://connect.example/x" } },
    });
    forProject.finalizeCmoSocialConnectionForProject.mockResolvedValue({
      data: { data: { state: "connected", choices: [] } },
    });
    await connectChannel("project-2", "x");
    expect(
      await finalizeChannel("project-2", {
        connectionId: "ca_1",
        sessionUri: "s_1",
      }),
    ).toEqual({ state: "connected" });
    expect(
      forProject.initiateCmoSocialConnectionForProject,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { projectId: "project-2" },
        body: expect.objectContaining({
          callbackUrl:
            "https://app.cmo.xyz/connect/callback?from=app&project=project-2",
        }),
      }),
    );
    expect(standardRoutes.postComposioCallbackComplete).toHaveBeenCalledWith(
      expect.objectContaining({ ...inBeta }),
    );
    expect(
      forProject.finalizeCmoSocialConnectionForProject,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { projectId: "project-2" },
        body: { connectionId: "ca_1" },
      }),
    );
  });

  it.each([
    [false, false, "google_analytics", true],
    [true, false, "google_search_console", false],
    [false, true, "google_analytics", false],
    [true, true, null, false],
  ] as const)(
    "rechecks SEO connections before starting Google (Analytics %s, Search Console %s)",
    async (analytics, search, first, pair) => {
      const measurement = [
        {
          provider: "google_analytics",
          status: analytics ? "connected" : "none",
        },
        {
          provider: "google_search_console",
          status: search ? "connected" : "none",
        },
      ];
      getCmoOverviewForProject.mockResolvedValueOnce({
        data: { data: { ...onScreen, measurement } },
      });
      forProject.getCmoSeoForProject.mockResolvedValueOnce({
        data: { data: { searchConsole: { status: "connected" } } },
      });
      forProject.setCmoGoogleAuditAccessForProject.mockResolvedValueOnce({
        data: { data: { access: "both" } },
      });
      await connectMeasurement(
        "project-2",
        "google_analytics",
        "seo",
        true,
        "both",
      );
      const connect = forProject.connectCmoMeasurementForProject;
      if (!first) {
        expect(
          forProject.setCmoGoogleAuditAccessForProject,
        ).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            path: { projectId: "project-2" },
            body: { access: "both" },
          }),
        );
        expect(connect).not.toHaveBeenCalled();
        return;
      }
      expect(connect).toHaveBeenCalledTimes(1);
      const request = connect.mock.calls[0][0];
      expect(request.path.provider).toBe(first);
      const url = new URL(request.body.returnUrl);
      expect(url.searchParams.get("from")).toBe("seo");
      expect(url.searchParams.has("pair")).toBe(pair);
      expect(url.searchParams.has("audit")).toBe(true);
      expect(JSON.parse(cookieJar.get("cmo-audit-project-2")!)).toMatchObject({
        nonce: url.searchParams.get("audit"),
        access: "both",
        provider: first,
      });
    },
  );

  it("refuses a different Google service or a pending authorization on the verifier return", async () => {
    for (const [provider, status] of [
      ["google_analytics", "ACTIVE"],
      ["google_search_console", "PENDING"],
    ]) {
      standardRoutes.completeSokoBotIntegrationAuth.mockResolvedValueOnce({
        data: { data: { provider, status } },
      });
      expect(
        await finalizeMeasurement("project-2", "google_search_console", "s_1"),
      ).toBe(false);
    }
  });

  it("sends the provider back with the Project it started from", async () => {
    await connectAds("project-2", "meta_ads", "onboarding");
    await connectMeasurement("project-2", "google_analytics", "app");
    expect(forProject.connectCmoAdsForProject).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          returnUrl:
            "https://app.cmo.xyz/ads/callback?from=onboarding&project=project-2",
        },
      }),
    );
    expect(forProject.connectCmoMeasurementForProject).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          returnUrl:
            "https://app.cmo.xyz/measure/callback?provider=google_analytics&from=app&project=project-2",
        },
      }),
    );
  });

  describe("the CMO plan checkout", () => {
    it("starts Polar's checkout for the Project, coming back to its confirming step, or to the plans without paying", async () => {
      forProject.startCmoPlanCheckoutForProject?.mockResolvedValue({
        data: { data: { url: "https://polar.sh/checkout/c_1" } },
      });
      expect(await startPlanCheckout("project-2", "year", "growth")).toEqual({
        url: "https://polar.sh/checkout/c_1",
        error: null,
      });
      expect(forProject.startCmoPlanCheckoutForProject).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { projectId: "project-2" },
          body: {
            interval: "year",
            tier: "growth",
            returnUrl: "https://app.cmo.xyz/?project=project-2&step=subscribed",
            backUrl: "https://app.cmo.xyz/?project=project-2",
          },
        }),
      );
    });

    it("hands Core's refusal back as text", async () => {
      forProject.startCmoPlanCheckoutForProject?.mockResolvedValue({
        error: { message: "This Cuso already has a CMO subscription" },
      });
      expect(await startPlanCheckout("project-2", "month", "starter")).toEqual({
        url: null,
        error: "This Cuso already has a CMO subscription",
      });
    });

    it("lists the plans, and none when Core cannot read them", async () => {
      listCmoPlans.mockResolvedValueOnce({
        data: { data: [{ tier: "growth" }] },
      });
      expect(await loadPlans()).toEqual([{ tier: "growth" }]);
      listCmoPlans.mockResolvedValueOnce({
        error: { message: "Polar is not configured" },
      });
      expect(await loadPlans()).toEqual([]);
    });
  });

  it("starts a top-up checkout for the named Cuso and comes back to him", async () => {
    forProject.startCmoTopUpForProject.mockResolvedValue({
      data: { data: { url: "https://polar.example/checkout/1" } },
    });

    const result = await startTopUp("project-2");

    expect(result).toEqual({
      url: "https://polar.example/checkout/1",
      error: null,
    });
    expect(forProject.startCmoTopUpForProject).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { projectId: "project-2" },
        body: { returnUrl: "https://app.cmo.xyz/?project=project-2" },
      }),
    );
  });

  it("says why a top-up checkout could not start", async () => {
    forProject.startCmoTopUpForProject.mockResolvedValue({
      error: { message: "A top-up needs an active CMO subscription" },
    });

    expect(await startTopUp("project-2")).toEqual({
      url: null,
      error: "A top-up needs an active CMO subscription",
    });
  });

  describe("Trend Radar actions", () => {
    const authHeader = {
      headers: { authorization: "Bearer t" },
    };

    it("loads watchlist, breakouts and post detail through dedicated CMO routes", async () => {
      forProject.getCmoTrendWatchlistForProject.mockResolvedValue({
        data: { data: { sources: [], maxSources: 15, remainingSlots: 15 } },
        response: { status: 200 },
      });
      forProject.listCmoTrendBreakoutsForProject.mockResolvedValue({
        data: { data: { breakouts: [], risingFormats: [] } },
        response: { status: 200 },
      });
      forProject.getCmoTrendPostForProject.mockResolvedValue({
        data: { data: { id: "post-1", transcript: "hello" } },
        response: { status: 200 },
      });

      const watchlist = await loadTrendWatchlist("project-2");
      expect(watchlist).toEqual({
        watchlist: { sources: [], maxSources: 15, remainingSlots: 15 },
        error: null,
      });
      expect(forProject.getCmoTrendWatchlistForProject).toHaveBeenCalledWith(
        expect.objectContaining({
          ...authHeader,
          path: { projectId: "project-2" },
        }),
      );

      const breakouts = await loadTrendBreakouts("project-2", {
        platform: "tiktok",
        windowDays: 7,
      });
      expect(breakouts).toEqual({
        data: { breakouts: [], risingFormats: [] },
        error: null,
      });
      expect(forProject.listCmoTrendBreakoutsForProject).toHaveBeenCalledWith(
        expect.objectContaining({
          ...authHeader,
          path: { projectId: "project-2" },
          query: {
            platform: "tiktok",
            windowDays: 7,
            limit: 30,
            includeNichePeers: "true",
          },
        }),
      );

      const post = await loadTrendPost("project-2", "post-1");
      expect(post).toEqual({
        post: { id: "post-1", transcript: "hello" },
        error: null,
      });
      expect(forProject.getCmoTrendPostForProject).toHaveBeenCalledWith(
        expect.objectContaining({
          ...authHeader,
          path: { projectId: "project-2", postId: "post-1" },
        }),
      );
      expect(getCmoOverviewForProject).not.toHaveBeenCalled();
    });

    it("adds, removes and refreshes trend sources via CMO routes and maps 409, 422, 404 and network errors", async () => {
      forProject.addCmoTrendSourceForProject.mockResolvedValueOnce({
        data: { data: { id: "src-1" } },
        response: { status: 201 },
      });

      const added = await addTrendSource("project-2", {
        platform: "tiktok",
        handle: "@creator",
        role: "CATEGORY_CREATOR",
      });
      expect(added).toEqual({
        source: { id: "src-1" },
        error: null,
      });
      expect(forProject.addCmoTrendSourceForProject).toHaveBeenCalledWith(
        expect.objectContaining({
          ...authHeader,
          path: { projectId: "project-2" },
          body: {
            platform: "tiktok",
            handle: "@creator",
            role: "CATEGORY_CREATOR",
          },
        }),
      );
      expect(forProject.getCmoTrendWatchlistForProject).not.toHaveBeenCalled();

      // 409 cap reached
      forProject.addCmoTrendSourceForProject.mockResolvedValueOnce({
        data: undefined,
        error: {
          kind: "trend_source_limit_reached",
          message: "Watchlist cap of 15 reached",
        },
        response: { status: 409 },
      });
      const capped = await addTrendSource("project-2", {
        platform: "tiktok",
        handle: "@overflow",
      });
      expect(capped.error).toContain("15 accounts");

      // 422 invalid handle
      forProject.addCmoTrendSourceForProject.mockResolvedValueOnce({
        data: undefined,
        error: { message: "Invalid handle for x" },
        response: { status: 422 },
      });
      const invalid = await addTrendSource("project-2", {
        platform: "x",
        handle: "not valid",
      });
      expect(invalid.error).toContain("valid handle or profile link");

      // 422 Preprod mainnet-only refusal
      forProject.listCmoTrendBreakoutsForProject.mockResolvedValueOnce({
        data: undefined,
        error: {
          kind: "mainnet_only_feature",
          message: "Only available on Mainnet",
        },
        response: { status: 422 },
      });
      const preprod = await loadTrendBreakouts("project-2");
      expect(preprod.error).toContain("Preprod");

      // Remove 200 and 404
      forProject.removeCmoTrendSourceForProject.mockResolvedValueOnce({
        data: { data: { id: "src-1", trendAccountId: "acc-1" } },
        response: { status: 200 },
      });
      expect(await removeTrendSource("project-2", "src-1")).toEqual({
        removedId: "src-1",
        error: null,
      });
      expect(forProject.removeCmoTrendSourceForProject).toHaveBeenCalledWith(
        expect.objectContaining({
          ...authHeader,
          path: { projectId: "project-2", sourceId: "src-1" },
        }),
      );

      forProject.removeCmoTrendSourceForProject.mockResolvedValueOnce({
        data: undefined,
        error: { message: "Not found" },
        response: { status: 404 },
      });
      expect(await removeTrendSource("project-2", "missing")).toEqual({
        removedId: null,
        error: "That account is already off your watchlist.",
      });

      // Refresh success and network error
      forProject.refreshCmoTrendsForProject.mockResolvedValueOnce({
        data: { data: { polled: 2, skippedCooldown: 1 } },
        response: { status: 200 },
      });
      const refreshed = await refreshTrends("project-2");
      expect(refreshed).toEqual({
        summary: { polled: 2, skippedCooldown: 1 },
        error: null,
      });
      expect(forProject.refreshCmoTrendsForProject).toHaveBeenCalledWith(
        expect.objectContaining({
          ...authHeader,
          path: { projectId: "project-2" },
        }),
      );

      forProject.refreshCmoTrendsForProject.mockRejectedValueOnce(
        new Error("ECONNRESET"),
      );
      const offline = await refreshTrends("project-2");
      expect(offline).toEqual({
        summary: null,
        error: "Could not refresh your watchlist right now. Try again.",
      });

      // Discover watchlist success and network error
      forProject.discoverCmoTrendWatchlistForProject.mockResolvedValueOnce({
        data: {
          data: {
            added: 4,
            sources: [],
            maxSources: 15,
            remainingSlots: 11,
          },
        },
        response: { status: 200 },
      });
      const discovered = await discoverTrendWatchlist("project-2", {
        onlyIfNeverSeeded: true,
      });
      expect(discovered).toEqual({
        result: {
          added: 4,
          sources: [],
          maxSources: 15,
          remainingSlots: 11,
        },
        error: null,
      });
      expect(
        forProject.discoverCmoTrendWatchlistForProject,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          ...authHeader,
          path: { projectId: "project-2" },
          body: { onlyIfNeverSeeded: true },
        }),
      );

      forProject.discoverCmoTrendWatchlistForProject.mockRejectedValueOnce(
        new Error("ECONNRESET"),
      );
      const discoverOffline = await discoverTrendWatchlist("project-2");
      expect(discoverOffline).toEqual({
        result: null,
        error: "Could not find accounts for your market right now. Try again.",
      });
    });

    it("mints a public strategy share link via createCmoStrategyShareForProject", async () => {
      forProject.createCmoStrategyShareForProject.mockResolvedValueOnce({
        data: {
          data: {
            token: "abc.sig",
            shareUrl: "https://app.cmo.xyz/share/strategy/abc.sig",
          },
        },
        response: { status: 200 },
      });

      await expect(shareStrategy("project-2")).resolves.toEqual({
        shareUrl: "https://app.cmo.xyz/share/strategy/abc.sig",
        error: null,
      });

      forProject.createCmoStrategyShareForProject.mockResolvedValueOnce({
        data: undefined,
        response: { status: 404 },
      });

      await expect(shareStrategy("project-2")).resolves.toEqual({
        shareUrl: null,
        error: "There is no strategy to share yet.",
      });
    });
  });
});

it("returns the accepted replacement ID without coupling it to an overview refresh", async () => {
  forProject.generateCmoCalendarEntryForProject.mockResolvedValueOnce({
    data: {
      data: { queued: true, affectedEntryIds: ["commercial:replacement"] },
    },
  });
  await expect(retryCommercial("project-1", "original")).resolves.toEqual({
    replacementId: "replacement",
    error: null,
  });
  expect(forProject.generateCmoCalendarEntryForProject).toHaveBeenCalledWith(
    expect.objectContaining({
      path: { projectId: "project-1", id: "original" },
      query: { action: "retryCommercial" },
    }),
  );
  expect(getCmoOverviewForProject).not.toHaveBeenCalled();
});

it("requests and returns only the commercial Chat focused", async () => {
  forProject.getCmoCalendarForProject.mockResolvedValueOnce({
    data: { data: { commercials: [{ id: "latest" }, { id: "older" }] } },
  });
  await expect(loadCommercial("project-1", "older")).resolves.toEqual({
    id: "older",
  });
  expect(forProject.getCmoCalendarForProject).toHaveBeenCalledWith(
    expect.objectContaining({
      path: { projectId: "project-1" },
      query: { commercialId: "older" },
    }),
  );
});
