import { expectConsole } from "@sokosumi/utils/test-console";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_CATALOG, TEST_LABELS } from "./studio-fixtures";
import type { StudioAsset, StudioJob } from "./types";

const mocks = vi.hoisted(() => ({
  studioChatModuleLoad: vi.fn(),
  useEveAgent: vi.fn(() => ({
    status: "idle" as const,
    messages: [],
    session: null,
    error: null,
    send: vi.fn(),
    prewarm: vi.fn(),
    resume: vi.fn(),
  })),
}));

vi.mock("next/image", () => import("@/test/next-image"));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/studio",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({ dateTime: () => "today" }),
}));

vi.mock("eve/react", () => ({
  useEveAgent: mocks.useEveAgent,
}));

vi.mock("./studio-batch-compare", () => ({
  StudioBatchCompareButton: () => null,
}));

vi.mock("./studio-website-tools", () => ({
  StudioWebsiteTools: () => null,
}));

vi.mock("./studio-model-scoreboard", () => ({
  StudioModelScoreboard: () => null,
}));

vi.mock("@/lib/actions/image-studio/action", () => ({
  listStudioBatchAssets: vi.fn(),
  saveStudioAdHeadline: vi.fn(),
  requestImageJobCancel: vi.fn(),
  prepareStudioAssetSocialMedia: vi.fn(),
  writeStudioAssetCaption: vi.fn(),
  startVideoGeneration: vi.fn(),
}));

vi.mock("@/lib/actions/image-studio/feedback", () => ({
  hideStudioAsset: vi.fn(),
  rateStudioAsset: vi.fn(),
  recordStudioAssetView: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./use-studio-state", () => ({
  useStudioState: ({
    initialState,
  }: {
    initialState: {
      assets: StudioAsset[];
      jobs: StudioJob[];
    };
  }) => ({
    state: initialState,
    selectedAsset: initialState.assets[0] ?? null,
    selectAsset: vi.fn(),
    activeJobs: [],
    refresh: vi.fn().mockResolvedValue(undefined),
    loadOlder: vi.fn().mockResolvedValue(undefined),
    hasOlder: false,
    isRefreshing: false,
    sort: "newest" as const,
    error: null,
  }),
}));

vi.mock("./use-generation-queue", () => ({
  useGenerationQueue: () => ({
    failed: [],
    queued: [],
    enqueue: vi.fn(),
    waitingForSlot: false,
  }),
}));

const ASSET = {
  id: "asset-1",
  rootId: "asset-1",
  parentId: null,
  jobId: "job-1",
  projectId: "proj-1",
  version: 1,
  prompt: "Studio product photo",
  model: "flux",
  settings: { aspectRatio: "1:1" },
  mimeType: "image/png",
  width: 1024,
  height: 1024,
  bytes: 1024,
  createdAt: new Date("2026-09-25T12:00:00Z"),
  product: { id: "mug", name: "Stoneware mug" },
} as unknown as StudioAsset;

async function renderFreshStudio(assets: StudioAsset[] = [ASSET]) {
  const { ImageStudio } = await import("./image-studio");
  return render(
    <NuqsTestingAdapter>
      <ImageStudio
        catalog={TEST_CATALOG}
        initialSelectedAssetId={null}
        initialState={{ assets, jobs: [], nextCursor: null }}
        labels={TEST_LABELS}
        projectId="proj-1"
      />
    </NuqsTestingAdapter>,
  );
}

describe("ImageStudio assistant lazy boundary", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    window.sessionStorage.clear();
    vi.doMock("./studio-chat", async (importOriginal) => {
      mocks.studioChatModuleLoad();
      return importOriginal<typeof import("./studio-chat")>();
    });
  });

  afterEach(() => {
    vi.doUnmock("./studio-chat");
  });

  it("does not load StudioChat on mount while the assistant has never opened", async () => {
    await renderFreshStudio();

    expect(
      screen.getByRole("button", { name: "Assistant.title" }),
    ).toBeVisible();
    expect(mocks.studioChatModuleLoad).not.toHaveBeenCalled();
    expect(mocks.useEveAgent).not.toHaveBeenCalled();
  });

  it("preloads StudioChat on toolbar assistant intent without mounting it", async () => {
    await renderFreshStudio();

    const trigger = screen.getByRole("button", { name: "Assistant.title" });
    fireEvent.pointerEnter(trigger);

    await waitFor(() => expect(mocks.studioChatModuleLoad).toHaveBeenCalled());
    expect(mocks.useEveAgent).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("complementary", { name: "Assistant.title" }),
    ).not.toBeInTheDocument();
  });

  it("preloads StudioChat when opening the lightbox without opening the panel", async () => {
    await renderFreshStudio();

    fireEvent.click(screen.getByRole("button", { name: /^openDetails/ }));
    expect(screen.getByRole("dialog")).toBeVisible();

    await waitFor(() => expect(mocks.studioChatModuleLoad).toHaveBeenCalled());
    expect(mocks.useEveAgent).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("complementary", { name: "Assistant.title" }),
    ).not.toBeInTheDocument();
  });

  it("contains a chunk load rejection during an open inside the assistant panel and recovers on retry", async () => {
    const pendingFailure = Promise.withResolvers<void>();
    let attempts = 0;
    vi.doMock("./studio-chat", async (importOriginal) => {
      attempts += 1;
      mocks.studioChatModuleLoad();
      if (attempts === 1) {
        await pendingFailure.promise;
        throw new Error("chunk load failed");
      }
      return importOriginal<typeof import("./studio-chat")>();
    });

    await renderFreshStudio();

    const promptBox = screen.getByRole("textbox", {
      name: "promptPlaceholder",
    });
    fireEvent.change(promptBox, { target: { value: "Keep this brief" } });

    // Open the panel while the import is still pending, then reject it.
    fireEvent.click(screen.getByRole("button", { name: "Assistant.title" }));
    const panel = screen.getByRole("complementary", {
      name: "Assistant.title",
    });
    expect(panel.querySelector('[aria-busy="true"]')).toBeInTheDocument();

    expectConsole(
      "error",
      "Error: [vitest] There was an error when mocking a module.",
    );
    await act(async () => {
      pendingFailure.resolve();
      await Promise.resolve();
    });

    // The failure stays inside the assistant panel; Studio's gallery and draft survive.
    const alert = await within(panel).findByRole("alert");
    expect(within(alert).getByText("Assistant.refreshFailed")).toBeVisible();
    expect(promptBox).toHaveValue("Keep this brief");

    // Clicking retry creates a fresh lazy load and mounts the composer.
    fireEvent.click(
      within(alert).getByRole("button", { name: "Assistant.retryConnection" }),
    );
    expect(
      await within(panel).findByRole("textbox", { name: "placeholder" }),
    ).toBeVisible();
    expect(mocks.studioChatModuleLoad).toHaveBeenCalledTimes(2);
    expect(promptBox).toHaveValue("Keep this brief");
  });

  it("mounts StudioChat once on first open, keeps it mounted across close/reopen, and preserves draft, session, and mobile focus", async () => {
    const nativeMatch = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const media = nativeMatch(query);
      if (query === "(min-width: 64rem)")
        Object.defineProperty(media, "matches", { value: false });
      return media;
    });

    window.sessionStorage.setItem(
      "sokosumi:image-studio:session:proj-1",
      "sess-restored",
    );
    window.sessionStorage.setItem(
      "sokosumi:image-studio:draft:proj-1",
      "Make the mug warmer",
    );

    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });

    await renderFreshStudio();

    const trigger = screen.getByRole("button", { name: "Assistant.title" });
    fireEvent.click(trigger);

    const panel = screen.getByRole("complementary", {
      name: "Assistant.title",
    });
    const closeButton = within(panel).getByRole("button", { name: "close" });

    // Focus moves to the panel close button immediately on open, even before StudioChat resolves.
    act(() => {
      for (const cb of rafCallbacks.splice(0)) cb(0);
    });
    expect(closeButton).toHaveFocus();

    const composer = await within(panel).findByRole("textbox", {
      name: "placeholder",
    });
    expect(composer).toHaveValue("Make the mug warmer");
    expect(mocks.useEveAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        initialSession: { sessionId: "sess-restored", streamIndex: 0 },
        resume: true,
      }),
    );

    fireEvent.change(composer, { target: { value: "Updated draft" } });

    // Close hides the panel without unmounting StudioChat and returns focus to the trigger.
    fireEvent.click(closeButton);
    act(() => {
      for (const cb of rafCallbacks.splice(0)) cb(0);
    });
    expect(panel).toHaveAttribute("hidden");
    expect(trigger).toHaveFocus();

    // Reopen restores the same mounted instance with the draft intact.
    fireEvent.click(trigger);
    act(() => {
      for (const cb of rafCallbacks.splice(0)) cb(0);
    });
    expect(panel).not.toHaveAttribute("hidden");
    expect(closeButton).toHaveFocus();
    expect(
      within(panel).getByRole("textbox", { name: "placeholder" }),
    ).toHaveValue("Updated draft");
  });

  it("retries loading StudioChat after a transient preload failure", async () => {
    let attempts = 0;
    vi.doMock("./studio-chat", async (importOriginal) => {
      attempts += 1;
      mocks.studioChatModuleLoad();
      if (attempts === 1) {
        throw new Error("chunk load failed");
      }
      return importOriginal<typeof import("./studio-chat")>();
    });

    await renderFreshStudio();

    const trigger = screen.getByRole("button", { name: "Assistant.title" });
    fireEvent.pointerEnter(trigger);
    await waitFor(() =>
      expect(mocks.studioChatModuleLoad).toHaveBeenCalledTimes(1),
    );

    // Subsequent open retries the dynamic import instead of staying stuck on the failed preload.
    fireEvent.click(trigger);
    const panel = screen.getByRole("complementary", {
      name: "Assistant.title",
    });
    expect(
      await within(panel).findByRole("textbox", { name: "placeholder" }),
    ).toBeVisible();
    expect(mocks.studioChatModuleLoad).toHaveBeenCalledTimes(2);
  });

  it("shows the loading state while a cold first open is in flight, then renders the composer when ready", async () => {
    const deferred = Promise.withResolvers<void>();
    vi.doMock("./studio-chat", async (importOriginal) => {
      mocks.studioChatModuleLoad();
      const mod = await importOriginal<typeof import("./studio-chat")>();
      await deferred.promise;
      return mod;
    });

    await renderFreshStudio();

    const trigger = screen.getByRole("button", { name: "Assistant.title" });
    fireEvent.click(trigger);

    const panel = screen.getByRole("complementary", {
      name: "Assistant.title",
    });
    expect(panel.querySelector('[aria-busy="true"]')).toBeInTheDocument();
    expect(
      within(panel).queryByRole("textbox", { name: "placeholder" }),
    ).not.toBeInTheDocument();

    deferred.resolve();

    expect(
      await within(panel).findByRole("textbox", { name: "placeholder" }),
    ).toBeVisible();
    expect(panel.querySelector('[aria-busy="true"]')).not.toBeInTheDocument();
  });
});
