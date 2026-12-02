import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { seoTestWorkspace } from "./seo-test-fixture";
import { SeoWorkspace } from "./seo-workspace";

// The App Router's `next/dynamic` (the build aliases it; plain Node resolves the Pages Router one): these tests
// check what the reader sees while a tab's chunk is on its way.
vi.mock("next/dynamic", async () => {
  const appDynamic = await import("next/dist/shared/lib/app-dynamic");
  return { default: appDynamic.default };
});
const chunks = vi.hoisted(() => {
  let release = () => {};
  const rankings = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { rankings, release: () => release(), trafficLoaded: vi.fn() };
});

vi.mock("./seo-rankings", async () => {
  await chunks.rankings;
  return { SeoRankings: () => <p>Rankings content</p> };
});
vi.mock("./seo-traffic", () => {
  chunks.trafficLoaded();
  return { SeoTraffic: () => <p>Traffic content</p> };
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

function renderWorkspace() {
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

beforeEach(() => {
  // No idle time: only the reader's own intent loads a tab here.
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
});

describe("SEO workspace chunks", () => {
  it("shows a tab's loading shape under the same header until its chunk is in", async () => {
    const user = userEvent.setup();
    renderWorkspace();

    await user.click(screen.getByRole("tab", { name: "Rankings" }));

    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByRole("status")).toHaveTextContent("Loading");
    expect(screen.getByRole("link", { name: "All audits" })).toBeVisible();

    chunks.release();
    expect(await within(panel).findByText("Rankings content")).toBeVisible();
    expect(within(panel).queryByRole("status")).not.toBeInTheDocument();
  });

  it("starts loading a tab when the pointer reaches it", async () => {
    const user = userEvent.setup();
    renderWorkspace();
    expect(chunks.trafficLoaded).not.toHaveBeenCalled();

    await user.hover(screen.getByRole("tab", { name: "Traffic" }));

    await vi.waitFor(() => expect(chunks.trafficLoaded).toHaveBeenCalled());
    expect(screen.getByRole("tab", { name: "Agent" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});
