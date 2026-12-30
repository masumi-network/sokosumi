import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import { disconnectSeoStatisticsAction } from "@/lib/actions/seo-connections/action";
import messages from "../../../../../messages/en.json";
import { seoTestWorkspace } from "./seo-test-fixture";
import { SeoWebAnalyticsSources } from "./seo-web-analytics-sources";

vi.mock("@/lib/actions/seo-connections/action", () => ({
  connectSeoStatisticsAction: vi.fn(),
  finalizeSeoStatisticsAction: vi.fn(),
  disconnectSeoStatisticsAction: vi.fn(async () => ({
    ok: true,
    value: { disconnected: true },
  })),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "owner" } },
  }),
}));

const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function view(connected: string[], readStatus = 200) {
  const reads: { url: string; body: Record<string, string> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const last = input.split("/").at(-1) ?? "";
      if (input.includes("/seo/connections/"))
        return Response.json({
          provider: last,
          name: last,
          status: connected.includes(last) ? "connected" : "not_connected",
          source: "native",
          connectionVersion: "a".repeat(64),
        });
      if (last === "sites")
        return Response.json({
          sites: [
            { id: "one", name: "one.test", hosts: ["one.test"] },
            { id: "two", name: "two.test", hosts: ["two.test"] },
          ],
        });
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        reads.push({ url: input, body });
        if (readStatus !== 200)
          return Response.json({ error: "x" }, { status: readStatus });
        return Response.json({
          provider: last,
          siteId: body.siteId,
          siteName: "two.test",
          from: body.from,
          to: body.to,
          totals: { visitors: null, visits: 1200, pageviews: 3400 },
          pages: [
            {
              host: null,
              path: "/pricing",
              visitors: null,
              visits: null,
              pageviews: 77,
            },
          ],
          sources: [],
          sampled: true,
          limited: false,
        });
      }
      return Response.json({ reports: [] });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoWebAnalyticsSources data={seoTestWorkspace()} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { reads, user: userEvent.setup() };
}

it("opens one connection for each source the reader ticks", async () => {
  const { user } = view([]);
  const group = within(screen.getByRole("group", { name: "Other analytics" }));
  expect(group.queryByRole("button")).toBeNull();
  await user.click(group.getByRole("checkbox", { name: "Plausible" }));
  await user.click(
    group.getByRole("checkbox", { name: "Cloudflare Web Analytics" }),
  );
  expect(
    await group.findByRole("button", { name: "Connect Plausible" }),
  ).toBeVisible();
  expect(
    group.getByRole("button", { name: "Connect Cloudflare Web Analytics" }),
  ).toBeVisible();
  expect(
    group.queryByRole("button", { name: "Connect Vercel Web Analytics" }),
  ).toBeNull();
  // Nothing is saved yet, so the tick goes without a question.
  await user.click(group.getByRole("checkbox", { name: "Plausible" }));
  expect(group.queryByRole("button", { name: "Connect Plausible" })).toBeNull();
});

it("reads the chosen site and never shows a missing metric as zero", async () => {
  const { user, reads } = view(["cloudflare_analytics"]);
  await user.click(await screen.findByRole("combobox", { name: "Site" }));
  await user.click(await screen.findByRole("option", { name: "two.test" }));
  expect(await screen.findByText("3,400")).toBeVisible();
  expect(screen.getByText("Not measured")).toBeVisible();
  expect(screen.getByText(/Estimated from a sample/)).toBeVisible();
  expect(reads).toHaveLength(1);
  expect(reads[0].url).toMatch(/\/web-analytics\/cloudflare_analytics$/);
  expect(reads[0].body).toMatchObject({ siteId: "two" });
});

it("says what to check when the provider refuses the key", async () => {
  const { user } = view(["cloudflare_analytics"], 422);
  await user.click(await screen.findByRole("combobox", { name: "Site" }));
  await user.click(await screen.findByRole("option", { name: "two.test" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Account Settings Read",
  );
});

it("asks before it removes a saved key", async () => {
  const { user } = view(["plausible"]);
  const box = screen.getByRole("checkbox", { name: "Plausible" });
  await waitFor(() => expect(box).toBeChecked());
  await screen.findByRole("combobox", { name: "Site" });
  await user.click(box);
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(disconnectSeoStatisticsAction).not.toHaveBeenCalled();
  expect(box).toBeChecked();
  await user.click(box);
  await user.click(
    await screen.findByRole("button", { name: "Disconnect Plausible" }),
  );
  await waitFor(() =>
    expect(disconnectSeoStatisticsAction).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "plausible" }),
    ),
  );
});
