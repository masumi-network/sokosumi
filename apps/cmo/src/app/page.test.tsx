import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LazyCmoApp } from "../components/app/cmo-app-entry";
import { CusoPicker } from "../components/cuso-picker";
import { NameSetup } from "../components/name-setup";
import { Onboarding } from "../components/onboarding";
import { LazyOnboardingFlow } from "../components/onboarding/flow-entry";
import { SignedIn } from "../components/signed-in";

const getSession = vi.fn();
const getUsersById = vi.fn();
const getUsersByIdSignUp = vi.fn();
const getUsersByIdOrganizations = vi.fn();
const loadOverview = vi.fn();
const loadShell = vi.fn();
const loadMonth = vi.fn();
const loadCusos = vi.fn();
const cookieJar = new Map<string, string>();

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined,
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));

vi.mock("../lib/auth", () => ({ getAuth: () => ({ api: { getSession } }) }));

vi.mock("../lib/core", () => ({
  renderRequestHeaders: async () => new Headers(),
  asSignedInPersonInPage: async () => ({
    headers: { authorization: "Bearer token_123" },
  }),
}));

vi.mock("@sokosumi/core-client", () => ({
  getUsersById,
  getUsersByIdOrganizations,
  getUsersByIdSignUp,
}));

vi.mock("./actions", () => ({ signIn: vi.fn(), signOut: vi.fn() }));

vi.mock("./name-actions", () => ({ saveName: vi.fn() }));

vi.mock("./cmo-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./cmo-actions")>()),
  loadOverview,
  loadShell,
  loadMonth,
  loadCusos,
  loadMessages: async () => [],
  skippedSteps: async () => [],
}));

const { default: HomePage } = await import("./page");
const { Home } = await import("./home");

type Page = ReactElement<{
  websiteUrl?: string;
  organizations?: { id: string; name: string }[];
  cusos?: { projectId: string }[];
  mayHire?: boolean;
  inviteOnly?: boolean;
  cusoPicker?: boolean;
  manyCusos?: boolean;
  overview?: { projectId: string };
  month?: Promise<unknown>;
  adsError?: string | null;
  measureError?: string | null;
  name?: string;
}>;

function render(error?: string | string[]): Promise<Page> {
  return HomePage({ searchParams: Promise.resolve({ error }) });
}

function open(params: Record<string, string>): Promise<Page> {
  return HomePage({ searchParams: Promise.resolve(params) }) as Promise<Page>;
}

/** A hired Cuso as Core lists him, and his overview once opened. */
function cuso(projectId: string) {
  return {
    projectId,
    businessName: `${projectId}.io`,
    websiteUrl: `https://${projectId}.io`,
    projectLogo: null,
    organizationId: "org-1",
    organizationName: "Agency",
    hiring: false,
    createdAt: new Date(),
  };
}
const hired = (projectId: string) => ({
  projectId,
  onboardingStep: "done",
  billing: { tier: null, viewerCanManage: false },
});

function userAnswer(firstName: string | null, lastName: string | null) {
  return {
    data: { data: { id: "user_1", name: "Ada", firstName, lastName } },
    response: new Response(null, { status: 200 }),
  };
}

function signUpAnswer(origin: string, context: Record<string, unknown>) {
  return {
    data: { data: { origin, context, createdAt: new Date() } },
    response: new Response(null, { status: 200 }),
  };
}

describe("CMO home page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({
      user: { name: "Ada Lovelace", email: "ada@example.com" },
    });
    getUsersById.mockResolvedValue(userAnswer("Ada", "Lovelace"));
    getUsersByIdSignUp.mockResolvedValue({
      error: { error: "Not Found" },
      response: new Response(null, { status: 404 }),
    });
    getUsersByIdOrganizations.mockResolvedValue({
      data: { data: [] },
      response: new Response(null, { status: 200 }),
    });
    cookieJar.clear();
    // Not hired yet, and on the hire allowlist.
    loadCusos.mockResolvedValue({ cusos: [], mayHire: true });
    // The app opens on the shell; the month follows it.
    loadShell.mockImplementation(async (projectId: string) =>
      ["project-1", "project-2", "project-3"].includes(projectId)
        ? hired(projectId)
        : null,
    );
    loadMonth.mockImplementation(async (projectId: string) => ({
      calendarRevision: `cal-${projectId}`,
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Without a session the home page goes to /login, which goes on to sign in.
  it("sends a visitor without a session to /login, without asking Core", async () => {
    getSession.mockResolvedValue(null);

    await expect(render()).rejects.toThrow("redirect /login");
    await expect(render("state_mismatch")).rejects.toThrow(
      "redirect /login?error=state_mismatch",
    );
    expect(getUsersById).not.toHaveBeenCalled();
  });

  it("opens the Cuso the address names, over the one last opened", async () => {
    cookieJar.set("cmo-last-cuso", "project-1");
    const page = await open({ project: "project-2" });

    expect(page.type).toBe(LazyCmoApp);
    expect(page.props.overview?.projectId).toBe("project-2");
    expect(loadShell).toHaveBeenCalledExactlyOnceWith("project-2");
    // The month is read beside the shell and sent on, not waited for.
    expect(loadMonth).toHaveBeenCalledExactlyOnceWith("project-2");
    // In by the time the page renders: one piece, nothing to stream.
    expect(page.props.overview).toMatchObject({
      calendarRevision: "cal-project-2",
    });
    expect(page.props.month).toBeUndefined();
    expect(loadOverview).not.toHaveBeenCalled();
    // Only for the sidebar's "Your Cusos", never to pick the Cuso.
    expect(loadCusos).toHaveBeenCalledTimes(1);
    expect(page.props.manyCusos).toBe(false);
  });

  it("streams a month still on its way after the page's frame", async () => {
    let arrive: (month: object) => void = () => undefined;
    loadMonth.mockReturnValueOnce(
      new Promise((resolve) => {
        arrive = resolve;
      }),
    );
    const page = await open({ project: "project-2" });

    expect(page.type).toBe(LazyCmoApp);
    expect(page.props.overview).not.toHaveProperty("calendarRevision");
    arrive({ calendarRevision: "cal-late" });
    await expect(page.props.month).resolves.toEqual({
      calendarRevision: "cal-late",
    });
  });

  it("opens the Cuso last opened on this device", async () => {
    cookieJar.set("cmo-last-cuso", "project-1");
    loadCusos.mockResolvedValue({
      cusos: [cuso("project-2"), cuso("project-1")],
      mayHire: true,
    });

    const page = await render();

    expect(page.props.overview?.projectId).toBe("project-1");
    expect(page.props.manyCusos).toBe(true);
  });

  it("opens the only Cuso directly, by an address this device remembers", async () => {
    loadCusos.mockResolvedValue({ cusos: [cuso("project-3")], mayHire: true });

    // The proxy writes the cookie for an address naming his Project.
    await expect(render()).rejects.toThrow("redirect /?project=project-3");
    expect(loadShell).not.toHaveBeenCalled();
  });

  it("shows the Cuso picker for several Cusos and none opened here before", async () => {
    loadCusos.mockResolvedValue({
      cusos: [cuso("project-2"), cuso("project-1")],
      mayHire: true,
    });

    const page = await render();

    expect(page.type).toBe(CusoPicker);
    expect(page.props.cusos?.map((item) => item.projectId)).toEqual([
      "project-2",
      "project-1",
    ]);
  });

  it.each([
    ["a Project the person can no longer use", { project: "project-gone" }],
    ["a remembered Cuso that was archived", {}],
  ])("falls through to the picker from %s", async (_label, params) => {
    cookieJar.set("cmo-last-cuso", "project-gone");
    loadCusos.mockResolvedValue({
      cusos: [cuso("project-2"), cuso("project-1")],
      mayHire: true,
    });

    expect((await open(params)).type).toBe(CusoPicker);
  });

  it("shows the picker for an unavailable address even with a usable remembered Cuso", async () => {
    cookieJar.set("cmo-last-cuso", "project-1");
    loadCusos.mockResolvedValue({ cusos: [cuso("project-1")], mayHire: true });

    expect((await open({ project: "project-gone" })).type).toBe(CusoPicker);
    expect(loadShell).toHaveBeenCalledExactlyOnceWith("project-gone");
  });

  it("falls through to the hire form from a Project the person can no longer use and no Cuso", async () => {
    expect((await open({ project: "project-gone" })).type).toBe(Onboarding);
  });

  it("shows the Cuso picker the account menu asks for, even for one Cuso", async () => {
    loadCusos.mockResolvedValue({ cusos: [cuso("project-3")], mayHire: true });

    expect((await open({ cusos: "1" })).type).toBe(CusoPicker);
  });

  it("opens the hire form after Start over, even when Cusos remain", async () => {
    cookieJar.set("cmo-last-cuso", "project-1");
    loadCusos.mockResolvedValue({ cusos: [cuso("project-1")], mayHire: true });

    const page = await open({ hire: "1" });

    expect(page.type).toBe(Onboarding);
    expect(loadShell).not.toHaveBeenCalled();
    // "Your Cusos" in the account menu leads back to the remaining ones.
    expect(page.props.cusoPicker).toBe(true);
  });

  it("leaves Your Cusos off the hire form for a person with no Cuso", async () => {
    const page = await render();

    expect(page.type).toBe(Onboarding);
    // The picker would only reload this hire form.
    expect(page.props.cusoPicker).toBe(false);
  });

  describe("for a person not on the hire allowlist", () => {
    it("shows the invite-only page instead of the hire form when they have no Cuso", async () => {
      loadCusos.mockResolvedValue({ cusos: [], mayHire: false });

      const page = await render();
      expect(page.type).toBe(SignedIn);
      expect(page.props.inviteOnly).toBe(true);
      expect(getUsersByIdOrganizations).not.toHaveBeenCalled();
    });

    it("still opens their Cuso", async () => {
      loadCusos.mockResolvedValue({
        cusos: [cuso("project-1")],
        mayHire: false,
      });

      await expect(render()).rejects.toThrow("redirect /?project=project-1");
      cookieJar.set("cmo-last-cuso", "project-1");
      expect((await render()).type).toBe(LazyCmoApp);
    });

    it("shows the invite-only page for the hire form's address", async () => {
      loadCusos.mockResolvedValue({
        cusos: [cuso("project-1")],
        mayHire: false,
      });

      const page = await open({ hire: "1" });
      expect(page.type).toBe(SignedIn);
      expect(page.props.inviteOnly).toBe(true);
    });

    it("shows the picker without hiring", async () => {
      loadCusos.mockResolvedValue({
        cusos: [cuso("project-1")],
        mayHire: false,
      });

      const page = await open({ cusos: "1" });
      expect(page.type).toBe(CusoPicker);
      expect(page.props.mayHire).toBe(false);
    });
  });

  it("asks where Cuso goes for a person with organizations", async () => {
    getUsersByIdOrganizations.mockResolvedValue({
      data: { data: [{ id: "org-1", name: "Agency", slug: "agency" }] },
      response: new Response(null, { status: 200 }),
    });

    const page = await render();

    expect(page.type).toBe(Onboarding);
    expect(page.props.organizations).toEqual([{ id: "org-1", name: "Agency" }]);
  });

  it("goes straight to hiring Cuso, with no workspace question", async () => {
    const page = await render();

    expect(page.type).toBe(Onboarding);
    expect(page.props.websiteUrl).toBeUndefined();
    expect(page.props.organizations).toEqual([]);
    expect(getUsersById).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { id: "me" },
        headers: { authorization: "Bearer token_123" },
      }),
    );
  });

  it("starts the hiring form with the website the CMO sign-up link carried", async () => {
    getUsersByIdSignUp.mockResolvedValue(
      signUpAnswer("cmo", { url: "nmkr.io", plan: "pro" }),
    );

    const page = await render();

    expect(page.type).toBe(Onboarding);
    expect(page.props.websiteUrl).toBe("nmkr.io");
  });

  it.each([
    ["another origin", signUpAnswer("sokosumi", { url: "nmkr.io" })],
    ["no url", signUpAnswer("cmo", { plan: "pro" })],
    ["a url that is not text", signUpAnswer("cmo", { url: 42 })],
  ])("starts the hiring form empty for %s", async (_label, answer) => {
    getUsersByIdSignUp.mockResolvedValue(answer);
    const consoleError = vi.spyOn(console, "error");

    const page = await render();

    expect(page.props.websiteUrl).toBeUndefined();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it.each([
    ["answers 500", new Response(null, { status: 500 })],
    ["is unreachable", undefined],
  ])(
    "still shows the hiring form when Core %s for the sign-up",
    async (_label, response) => {
      getUsersByIdSignUp.mockResolvedValue({ error: {}, response });
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      const page = await render();

      expect(page.type).toBe(Onboarding);
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining("Core did not read the sign-up"),
      );
    },
  );

  it.each([
    ["no name parts", null, null],
    ["only a first name", "Ada", null],
    ["blank parts", " ", " "],
    ["a name too long to store", "A".repeat(64), "B".repeat(64)],
  ])(
    "asks a person with %s for their name before hiring",
    async (_label, firstName, lastName) => {
      getUsersById.mockResolvedValue(userAnswer(firstName, lastName));

      expect((await render()).type).toBe(NameSetup);
    },
  );

  it("keeps the signed-in shell when Core cannot list the Cusos", async () => {
    loadCusos.mockRejectedValue(new Error("down"));

    expect((await render()).type).toBe(SignedIn);
  });

  it("fails into the error page when Core cannot read the person", async () => {
    getUsersById.mockResolvedValue({
      error: { error: "Internal Server Error" },
      response: new Response(null, { status: 500 }),
    });

    await expect(render()).rejects.toThrow("(500)");
  });

  it.each([401, 403])(
    "sends the person to /login when Core refuses the token (%i)",
    async (status) => {
      getUsersById.mockResolvedValue({
        error: { error: "Unauthorized" },
        response: new Response(null, { status }),
      });

      await expect(render()).rejects.toThrow(
        "redirect /login?error=signed_out",
      );
    },
  );

  it.each([
    ["failed", "That ad connection didn't finish. Try again."],
    [
      "none",
      "That login has no ad account. Create one in Google Ads or Meta, then connect again.",
    ],
  ])(
    "parses /channels?ads=%s on the server and passes adsError to CmoApp",
    async (ads, expectedError) => {
      const page = (await Home({
        searchParams: Promise.resolve({ project: "project-1", ads }),
        view: "channels",
      })) as Page;

      expect(page.type).toBe(LazyCmoApp);
      expect(page.props.adsError).toBe(expectedError);
    },
  );

  it("names the person as Core has them, not as the sign-up session did", async () => {
    getSession.mockResolvedValue({
      user: { name: "", email: "ada@example.com" },
    });
    const page = (await Home({
      searchParams: Promise.resolve({ project: "project-1" }),
      view: "today",
    })) as Page;

    expect(page.type).toBe(LazyCmoApp);
    expect(page.props.name).toBe("Ada Lovelace");
  });

  it("parses /results?measure=failed on the server and passes measureError to CmoApp", async () => {
    const page = (await Home({
      searchParams: Promise.resolve({
        project: "project-1",
        measure: "failed",
      }),
      view: "results",
    })) as Page;

    expect(page.type).toBe(LazyCmoApp);
    expect(page.props.measureError).toBe(
      "That connection didn't finish. Try again.",
    );
  });

  it("routes an already-subscribed restarted project back into onboarding until the fresh strategy is approved", async () => {
    // The shell says he is hiring again; hiring opens on the whole overview.
    loadShell.mockResolvedValue({
      projectId: "project-1",
      roomId: "room-1",
      organizationSlug: "acme",
      onboardingStep: "brandBrain",
      strategyVersion: null,
      subscriptionActive: true,
      billing: { tier: "growth", status: "active", viewerCanManage: true },
    });
    loadOverview.mockResolvedValueOnce({
      projectId: "project-1",
      roomId: "room-1",
      organizationSlug: "acme",
      onboardingStep: "brandBrain",
      brandBrain: null,
      strategy: null,
      strategyVersion: null,
      subscriptionActive: true,
      billing: { tier: "growth", status: "active", viewerCanManage: true },
      channels: [{ id: "ch-1", provider: "linkedin", status: "ACTIVE" }],
    });

    const page = (await Home({
      searchParams: Promise.resolve({ project: "project-1" }),
      view: "today",
    })) as Page;

    expect(page.type).toBe(LazyOnboardingFlow);
    expect(page.props.overview?.projectId).toBe("project-1");
    expect(loadOverview).toHaveBeenCalledExactlyOnceWith("project-1");

    // Non-today views (such as /settings) redirect back to /?project=... while restarted onboarding runs.
    loadOverview.mockResolvedValueOnce({
      projectId: "project-1",
      roomId: "room-1",
      organizationSlug: "acme",
      onboardingStep: "brandBrain",
      brandBrain: null,
      strategy: null,
      strategyVersion: null,
      subscriptionActive: true,
      billing: { tier: "growth", status: "active", viewerCanManage: true },
      channels: [{ id: "ch-1", provider: "linkedin", status: "ACTIVE" }],
    });
    await expect(
      Home({
        searchParams: Promise.resolve({ project: "project-1" }),
        view: "settings",
      }),
    ).rejects.toThrow("redirect /?project=project-1");
  });
});
