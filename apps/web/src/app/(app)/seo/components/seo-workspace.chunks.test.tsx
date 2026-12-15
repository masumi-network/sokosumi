import { expectConsole } from "@sokosumi/utils/test-console";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { toast } from "sonner";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { seoTestWorkspace } from "./seo-test-fixture";

// The App Router's `next/dynamic` (the build aliases it; plain Node resolves the Pages Router one): these tests
// check what the reader sees while a chunk is on its way, or when it fails.
vi.mock("next/dynamic", async () => {
  const appDynamic = await import("next/dist/shared/lib/app-dynamic");
  return { default: appDynamic.default };
});

/** Each stubbed chunk records its loads; a test makes the next loads wait or fail. */
const chunks = vi.hoisted(() => {
  type Plan = "ok" | "fail" | Promise<void>;
  const plans = new Map<string, Plan[]>();
  const loaded = new Map<string, number>();
  return {
    plan(name: string, ...steps: Plan[]) {
      plans.set(name, steps);
    },
    loads: (name: string) => loaded.get(name) ?? 0,
    async load(name: string) {
      loaded.set(name, (loaded.get(name) ?? 0) + 1);
      const step = plans.get(name)?.shift() ?? "ok";
      if (step === "fail") throw new Error(`Failed to load chunk ${name}`);
      if (step !== "ok") await step;
    },
    reset() {
      plans.clear();
      loaded.clear();
    },
  };
});

vi.mock("@/lib/actions/seo/action", () => ({ mutateSeo: vi.fn() }));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "owner" } },
  }),
}));
vi.mock("next/navigation", async () => ({
  ...(await vi.importActual<typeof import("next/navigation")>(
    "next/navigation",
  )),
  useRouter: () => ({ push: vi.fn() }),
}));

/** Stub chunks, mocked afresh after each module reset: every test loads them for the first time. */
function mockChunks() {
  vi.doMock("./seo-rankings", async () => {
    await chunks.load("rankings");
    return { SeoRankings: () => <p>Keywords content</p> };
  });
  vi.doMock("./seo-competitors-tab", async () => {
    await chunks.load("competitors");
    return { SeoCompetitorsTab: () => <p>Competitors content</p> };
  });
  vi.doMock("./seo-traffic", async () => {
    await chunks.load("traffic");
    return { SeoTraffic: () => <p>Traffic content</p> };
  });
  vi.doMock("./seo-actions", async () => {
    await chunks.load("actions");
    return { SeoActions: () => <p>Actions content</p> };
  });
  vi.doMock("./seo-site-health-tab", async () => {
    await chunks.load("health");
    return { SeoSiteHealthTab: () => <p>Site health content</p> };
  });
  // The other dialogs, as light stubs: the reader's first reach for a control loads them all.
  vi.doMock("./seo-brief-dialog", () => ({ SeoBriefDialog: () => null }));
  vi.doMock("./seo-edit-dialog", () => ({ SeoEditDialog: () => null }));
  vi.doMock("./seo-analysis-dialog", () => ({ SeoAnalysisDialog: () => null }));
  vi.doMock("./seo-statistics-dialog", () => ({
    SeoStatisticsDialog: () => null,
  }));
  vi.doMock("./seo-improve", () => ({ SeoImproveDialog: () => null }));
  vi.doMock("./seo-page-change-dialog", async () => {
    await chunks.load("page_change");
    return {
      SeoPageChangeDialog: () => <div role="dialog">Page change dialog</div>,
    };
  });
}

async function renderWorkspace() {
  // A fresh module graph per test: each test loads its chunks for the first time.
  const { SeoWorkspace } = await import("./seo-workspace");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <NuqsTestingAdapter searchParams="?tab=agent" hasMemory>
          <SeoWorkspace workspace={seoTestWorkspace()} />
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

// The workspace's module graph is large. Transform it once here, outside any test's 5s timeout: on a loaded runner
// the first test's cold import took longer, timed out, and its render then landed inside the next test (two tab
// lists, act() warnings). After this, each test's fresh import (below, after `vi.resetModules`) only evaluates it.
beforeAll(async () => {
  await import("./seo-workspace");
}, 60_000);

beforeEach(() => {
  vi.resetModules();
  chunks.reset();
  mockChunks();
  // No idle time: only the reader's own intent loads a chunk here.
  vi.stubGlobal(
    "requestIdleCallback",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelIdleCallback", vi.fn());
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SEO workspace chunks", () => {
  it("shows a tab's loading shape under the same header until its chunk is in", async () => {
    let release = () => {};
    chunks.plan(
      "rankings",
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const user = userEvent.setup();
    await renderWorkspace();

    await user.click(screen.getByRole("tab", { name: "Keywords" }));

    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByRole("status")).toHaveTextContent("Loading");
    expect(screen.getByRole("link", { name: "All audits" })).toBeVisible();

    release();
    expect(await within(panel).findByText("Keywords content")).toBeVisible();
    expect(within(panel).queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps a tab whose chunk failed inside its panel, and loads it again on retry", async () => {
    // The pointer on the tab warms the chunk first: that speculative load fails quietly.
    chunks.plan("actions", "fail", "fail");
    // React and the boundary each report the failed load.
    expectConsole("error", "Error: [vitest]");
    expectConsole("error", "[seo-tab-error-boundary]");
    const user = userEvent.setup();
    await renderWorkspace();

    await user.click(screen.getByRole("tab", { name: "Actions" }));

    const panel = screen.getByRole("tabpanel");
    expect(
      await within(panel).findByText(
        messages.Components.DefaultErrorBoundary.error,
      ),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "All audits" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "Agent" })).toBeEnabled();

    await user.click(
      within(panel).getByRole("button", {
        name: messages.Components.DefaultErrorBoundary.tryAgain,
      }),
    );

    expect(await within(panel).findByText("Actions content")).toBeVisible();
    // The hover, the first render and the retry.
    expect(chunks.loads("actions")).toBe(3);
  });

  it("loads a failed tab afresh when the reader comes back to it", async () => {
    chunks.plan("actions", "fail", "fail");
    expectConsole("error", "Error: [vitest]");
    expectConsole("error", "[seo-tab-error-boundary]");
    const user = userEvent.setup();
    await renderWorkspace();

    await user.click(screen.getByRole("tab", { name: "Actions" }));
    expect(
      await screen.findByText(messages.Components.DefaultErrorBoundary.error),
    ).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Agent" }));
    await user.click(screen.getByRole("tab", { name: "Actions" }));

    expect(
      await within(screen.getByRole("tabpanel")).findByText("Actions content"),
    ).toBeVisible();
    expect(
      screen.queryByText(messages.Components.DefaultErrorBoundary.error),
    ).not.toBeInTheDocument();
  });

  it.each([
    ["the pointer reaches", (tab: HTMLElement) => userEvent.hover(tab)],
    [
      "a finger touches",
      (tab: HTMLElement) => {
        fireEvent.touchStart(tab);
      },
    ],
  ])("starts loading a tab when %s it", async (_, reach) => {
    await renderWorkspace();
    expect(chunks.loads("traffic")).toBe(0);

    await reach(screen.getByRole("tab", { name: "Traffic" }));

    await vi.waitFor(() => expect(chunks.loads("traffic")).toBe(1));
    expect(screen.getByRole("tab", { name: "Agent" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("starts loading the dialogs when the reader reaches for a control", async () => {
    const user = userEvent.setup();
    await renderWorkspace();
    expect(chunks.loads("page_change")).toBe(0);

    await user.hover(screen.getByRole("button", { name: "Manage SEO" }));

    await vi.waitFor(() => expect(chunks.loads("page_change")).toBe(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes a dialog whose chunk failed with a notice, and loads it again on the next open", async () => {
    // The hover on the menu warms the chunk first: that speculative load fails quietly.
    chunks.plan("page_change", "fail", "fail");
    expectConsole("error", "Error: [vitest]");
    expectConsole("error", "[seo-dialog-error-boundary]");
    const error = vi.spyOn(toast, "error");
    const user = userEvent.setup();
    await renderWorkspace();

    await user.click(screen.getByRole("button", { name: "Manage SEO" }));
    await user.click(screen.getByRole("menuitem", { name: "Record a change" }));

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        messages.Components.DefaultErrorBoundary.error,
      ),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All audits" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Manage SEO" }));
    await user.click(screen.getByRole("menuitem", { name: "Record a change" }));

    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Page change dialog",
    );
  });
});
