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
import {
  connectSeoStatisticsAction,
  disconnectSeoStatisticsAction,
  saveSeoConnectionKeyAction,
} from "@/lib/actions/seo-connections/action";
import messages from "../../../../../messages/en.json";
import { SeoStatisticsDialog } from "./seo-statistics-dialog";
import { seoTestWorkspace } from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

vi.mock("@/lib/actions/seo-connections/action", () => ({
  connectSeoStatisticsAction: vi.fn(),
  finalizeSeoStatisticsAction: vi.fn(),
  saveSeoConnectionKeyAction: vi.fn(),
  disconnectSeoStatisticsAction: vi.fn(async () => ({
    ok: true,
    value: { disconnected: true },
  })),
}));
// The window itself has tests of its own: here every press gets one that opens.
vi.mock("@/lib/composio/use-composio-oauth-popup", () => ({
  useComposioOAuthPopup: () => ({
    runPopupOAuth: async (run: (flow: unknown) => Promise<unknown>) => ({
      kind: "completed",
      value: await run({ nonce: "nonce", navigate: vi.fn() }),
    }),
  }),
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

function view(
  connected: string[],
  readStatus = 200,
  other: string = "not_connected",
) {
  const reads: { url: string; body: Record<string, string> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const last = input.split("/").at(-1) ?? "";
      if (input.includes("/seo/connections/"))
        return Response.json({
          provider: last,
          name: last,
          status: connected.includes(last) ? "connected" : other,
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
          events: [{ name: "signup", visitors: 8, count: 12 }],
          funnels: [
            {
              name: "Trial",
              ordered: true,
              steps: [
                { type: "page", value: "/trial", visitors: 200 },
                { type: "event", value: "trial_started", visitors: 50 },
              ],
            },
          ],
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
        <SeoStatisticsDialog
          model={
            {
              data: seoTestWorkspace(),
              filters: {},
              pending: false,
              setDialog: vi.fn(),
            } as unknown as SeoWorkspaceModel
          }
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { reads, user: userEvent.setup() };
}

type User = ReturnType<typeof userEvent.setup>;
/** A saved source keeps its settings and its account actions folded. */
async function unfold(user: User, name: string) {
  const toggle = await screen.findByRole("button", { name });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  return toggle;
}

const SOURCES = [
  "Search Console",
  "Google Analytics",
  "Plausible",
  "Umami",
  "Vercel Web Analytics",
  "Cloudflare Web Analytics",
];

it("offers one connect button for each source at once, and presses only its own", async () => {
  vi.mocked(connectSeoStatisticsAction).mockImplementation(
    () => new Promise(() => {}),
  );
  const { user } = view([]);
  expect(screen.queryByRole("checkbox")).toBeNull();
  for (const name of SOURCES)
    expect(
      await within(screen.getByRole("region", { name })).findByRole("button", {
        name: `Connect ${name}`,
      }),
    ).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Connect Google Analytics" }),
  );
  await waitFor(() =>
    expect(connectSeoStatisticsAction).toHaveBeenCalledTimes(1),
  );
  expect(connectSeoStatisticsAction).toHaveBeenCalledWith(
    expect.objectContaining({ provider: "ga4" }),
  );
  // The approval of one source does not hold up another one.
  expect(
    screen.getByRole("button", { name: "Connect Cloudflare Web Analytics" }),
  ).toBeEnabled();
});

it("keeps the way to remove a source that has to be connected again", async () => {
  const { user } = view([], 200, "needs_reconnect");
  const row = within(screen.getByRole("region", { name: "Plausible" }));
  expect(
    await row.findByRole("button", { name: "Reconnect Plausible" }),
  ).toBeVisible();
  await unfold(user, "Plausible");
  expect(await row.findByRole("button", { name: "Disconnect" })).toBeVisible();
  expect(row.queryByRole("button", { name: "Replace key" })).toBeNull();
});

it("reads the chosen site and leaves out a metric that is not measured", async () => {
  const { user, reads } = view(["cloudflare_analytics"]);
  const row = within(
    screen.getByRole("region", { name: "Cloudflare Web Analytics" }),
  );
  // The closed row says what is missing.
  expect(await row.findByText("Choose a site")).toBeVisible();
  await unfold(user, "Cloudflare Web Analytics");
  await user.click(await screen.findByRole("combobox", { name: "Site" }));
  await user.click(await screen.findByRole("option", { name: "two.test" }));
  expect(await screen.findByText("3,400")).toBeVisible();
  expect(row.getByText("Page views")).toBeVisible();
  expect(row.queryByText("Visitors")).toBeNull();
  expect(screen.getByText(/Estimated from a sample/)).toBeVisible();
  expect(reads).toHaveLength(1);
  expect(reads[0].url).toMatch(/\/web-analytics\/cloudflare_analytics$/);
  expect(reads[0].body).toMatchObject({ siteId: "two" });
});

it("shows events and the share of people who reach each funnel step", async () => {
  const { user } = view(["umami"]);
  await unfold(user, "Umami");
  await user.click(await screen.findByRole("combobox", { name: "Site" }));
  await user.click(await screen.findByRole("option", { name: "two.test" }));
  await user.click(
    await screen.findByText("Pages, sources, events and funnels"),
  );
  expect(screen.getByText("signup").closest("li")).toHaveTextContent("12");
  expect(screen.getByRole("heading", { name: "Funnel: Trial" })).toBeVisible();
  expect(screen.getByText("/trial").closest("li")).toHaveTextContent(/200$/);
  expect(screen.getByText("trial_started").closest("li")).toHaveTextContent(
    "50 (25%)",
  );
});

it("takes the key in the row, keeps it when the provider refuses it, and closes once it is saved", async () => {
  vi.mocked(saveSeoConnectionKeyAction)
    .mockResolvedValueOnce({
      ok: false,
      error: { code: "BAD_INPUT", status: 422 },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        provider: "umami",
        name: "Umami",
        status: "connected",
        source: "native",
        connectionVersion: "b".repeat(64),
      },
    });
  const { user } = view([]);
  const region = screen.getByRole("region", { name: "Umami" });
  const row = within(region);
  await user.click(await row.findByRole("button", { name: "Connect Umami" }));
  expect(connectSeoStatisticsAction).not.toHaveBeenCalled();
  const address = row.getByLabelText("Umami address");
  expect(address).toHaveFocus();
  await user.type(address, "stats.example.com");
  const key = row.getByLabelText("API key or token");
  expect(key).toHaveAttribute("type", "password");
  await user.type(key, "secret");
  await user.click(row.getByRole("button", { name: "Connect" }));
  expect(await row.findByRole("alert")).toHaveTextContent(
    "Umami did not accept this address and key",
  );
  expect(key).toHaveValue("secret");
  await user.click(row.getByRole("button", { name: "Connect" }));
  expect(await row.findByRole("combobox", { name: "Site" })).toBeVisible();
  expect(row.queryByLabelText("API key or token")).toBeNull();
  expect(region).toHaveFocus();
  expect(saveSeoConnectionKeyAction).toHaveBeenLastCalledWith({
    provider: "umami",
    viewerId: "owner",
    organizationId: "org",
    address: "stats.example.com",
    key: "secret",
  });
});

it("replaces the key of a connected source without removing it first", async () => {
  const { user } = view(["plausible"]);
  await unfold(user, "Plausible");
  await user.click(await screen.findByRole("button", { name: "Replace key" }));
  await waitFor(() =>
    expect(screen.getByLabelText("API key or token")).toHaveFocus(),
  );
  expect(screen.queryByLabelText("Umami address")).toBeNull();
  expect(screen.getByRole("button", { name: "Save key" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("region", { name: "Plausible" })).toHaveFocus();
  expect(disconnectSeoStatisticsAction).not.toHaveBeenCalled();
});

it("says what to check when the provider refuses the key", async () => {
  const { user } = view(["cloudflare_analytics"], 422);
  await unfold(user, "Cloudflare Web Analytics");
  await user.click(await screen.findByRole("combobox", { name: "Site" }));
  await user.click(await screen.findByRole("option", { name: "two.test" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Account Settings Read",
  );
});

it.each([
  ["plausible", "Plausible"],
  ["ga4", "Google Analytics"],
])("asks before it removes %s", async (provider, name) => {
  const { user } = view([provider]);
  await unfold(user, name);
  const disconnect = await screen.findByRole("button", { name: "Disconnect" });
  await user.click(disconnect);
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(disconnectSeoStatisticsAction).not.toHaveBeenCalled();
  await waitFor(() => expect(disconnect).toHaveFocus());
  await user.click(disconnect);
  await user.click(
    await screen.findByRole("button", { name: `Disconnect ${name}` }),
  );
  await waitFor(() =>
    expect(disconnectSeoStatisticsAction).toHaveBeenCalledWith(
      expect.objectContaining({ provider }),
    ),
  );
  // The row stays when its button goes, so the focus has a place.
  await waitFor(() =>
    expect(screen.getByRole("region", { name })).toHaveFocus(),
  );
});

it("forgets the error of the last key once another key is saved", async () => {
  vi.mocked(saveSeoConnectionKeyAction).mockResolvedValueOnce({
    ok: true,
    value: {
      provider: "plausible",
      name: "Plausible",
      status: "connected",
      source: "native",
      connectionVersion: "b".repeat(64),
    },
  });
  const { user } = view(["plausible"], 422);
  await unfold(user, "Plausible");
  const row = within(screen.getByRole("region", { name: "Plausible" }));
  await user.click(await row.findByRole("combobox", { name: "Site" }));
  await user.click(await screen.findByRole("option", { name: "two.test" }));
  expect(await row.findByText("Could not read this source")).toBeVisible();
  await user.click(row.getByRole("button", { name: "Replace key" }));
  await user.type(await row.findByLabelText("API key or token"), "good");
  await user.click(row.getByRole("button", { name: "Save key" }));
  expect(
    await row.findByText("Choose a site", { selector: "p" }),
  ).toBeVisible();
  expect(row.queryByText("Could not read this source")).toBeNull();
});

it("keeps the key form open while a key is checked, and drops its error with the fold", async () => {
  let answer: (value: {
    ok: false;
    error: { code: "BAD_INPUT"; status: number };
  }) => void = () => {};
  vi.mocked(saveSeoConnectionKeyAction).mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const { user } = view(["plausible"]);
  const toggle = await unfold(user, "Plausible");
  const row = within(screen.getByRole("region", { name: "Plausible" }));
  await user.click(await row.findByRole("button", { name: "Replace key" }));
  await user.type(await row.findByLabelText("API key or token"), "wrong");
  await user.click(row.getByRole("button", { name: "Save key" }));
  await user.click(toggle);
  expect(row.getByLabelText("API key or token")).toHaveValue("wrong");
  answer({ ok: false, error: { code: "BAD_INPUT", status: 422 } });
  expect(await row.findByRole("alert")).toBeVisible();
  await user.click(toggle);
  await waitFor(() =>
    expect(row.queryByLabelText("API key or token")).toBeNull(),
  );
  expect(row.queryByRole("alert")).toBeNull();
});
