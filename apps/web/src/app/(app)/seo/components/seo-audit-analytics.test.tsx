import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoAnalysisDialog } from "./seo-analysis-dialog";
import { seoTestMetric, seoTestWorkspace } from "./seo-test-fixture";
import { useSeoWorkspace } from "./use-seo-workspace";

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@/lib/actions/seo/action", () => ({ mutateSeo: mutate }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "owner" } },
  }),
}));

const copy = messages.App.Seo.analysis.analytics;
const SETTINGS = messages.App.Seo.statistics.title;
const EXAMPLE = { id: "properties/1", name: "example" };
const STAGING = { id: "properties/2", name: "example-staging" };
const BAKERY = { id: "properties/3", name: "Bakery" };

type Google = {
  status: string;
  connectionVersion?: string;
  /** Holds back the connection. */
  wait?: Promise<void>;
  /** Null: the list fails. */
  properties: { id: string; name: string }[] | null;
};
let google: Google;
/** The status of the Plausible connection; null: its read fails. */
let plausible: string | null;
let plausibleKey: string;
/** The sites this audit saved for its key sources; null: their read fails. */
let choices: object[] | null;
let requests: { url: string; method: string }[];
let client: QueryClient;

function withSavedProperty(data: ProjectSeoWorkspace, propertyId: string) {
  data.metrics = [
    seoTestMetric(),
    {
      ...seoTestMetric(),
      id: "sync:sessions",
      key: "sessions",
      source: "ga4",
      propertyId,
    },
  ];
  return data;
}

function addPage(data: ProjectSeoWorkspace, id: string, url: string) {
  data.pages.push({ ...data.pages[0], id, url });
  data.scope.pageIds.push(id);
}

function Harness({
  workspace,
  monitor,
}: {
  workspace: ProjectSeoWorkspace;
  monitor: boolean;
}) {
  const model = useSeoWorkspace(workspace);
  return (
    <SeoAnalysisDialog
      model={{ ...model, analysisKind: "audit_full" }}
      monitor={monitor}
    />
  );
}

function open(data = seoTestWorkspace(), monitor = false) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, method: init?.method ?? "GET" });
      if (url.endsWith("/connections/ga4")) {
        await google.wait;
        return Response.json({
          provider: "ga4",
          name: "Google Analytics",
          source: "native",
          status: google.status,
          connectionVersion: google.connectionVersion ?? "v1",
        });
      }
      if (url.endsWith("/web-analytics") && choices)
        return Response.json({ reports: choices });
      if (url.endsWith("/connections/plausible") && plausible)
        return Response.json({
          provider: "plausible",
          name: "Plausible",
          source: "native",
          status: plausible,
          connectionVersion: plausibleKey,
        });
      if (url.includes("/statistics/properties?provider=ga4"))
        return google.properties
          ? Response.json({
              provider: "ga4",
              status: "available",
              reason: null,
              properties: google.properties,
            })
          : new Response(null, { status: 503 });
      if (url.includes("/brief/suggestion"))
        return new Response(null, { status: 503 });
      return Response.json(data);
    }),
  );
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <NuqsTestingAdapter hasMemory>
          <Harness workspace={data} monitor={monitor} />
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  const dialog = within(screen.getByRole("dialog"));
  return {
    dialog,
    user: userEvent.setup(),
    picker: () => dialog.findByRole("combobox", { name: copy.label }),
    submit: () =>
      dialog.getByRole("button", {
        name: monitor
          ? messages.App.Seo.monitor.schedule.audit_full
          : /^Run (?:\d )?full audits?$/,
      }),
  };
}

function sent(call = 0) {
  const { body } = mutate.mock.calls[call][0].command;
  return body.analysis ?? body;
}

beforeEach(() => {
  mutate.mockReset();
  mutate.mockResolvedValue({ ok: true, value: null });
  google = { status: "connected", properties: [STAGING, EXAMPLE, BAKERY] };
  plausible = null;
  plausibleKey = "a";
  choices = [];
  requests = [];
});
afterEach(() => {
  client.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("Google Analytics in the full audit form", () => {
  it.each([false, true])(
    "names the production property of the site and sends it as required (monitor: %s)",
    async (monitor) => {
      const { user, picker, submit } = open(undefined, monitor);
      expect(await picker()).toHaveTextContent(/^example$/);
      expect(await picker()).toHaveAccessibleDescription(
        "Matched to example.com. Change it if it’s not the right one.",
      );
      await waitFor(() => expect(submit()).toBeEnabled());
      await user.click(submit());
      await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
      expect(sent()).toMatchObject({
        analyticsPropertyId: EXAMPLE.id,
        requireAnalytics: true,
      });
    },
  );

  it("asks before the run when no property clearly fits, and changes no saved choice", async () => {
    google.properties = [BAKERY];
    const { dialog, user, picker, submit } = open();
    await picker();
    expect(
      dialog.getByText(
        "Choose the property for example.com, or continue without Analytics.",
      ),
    ).toBeVisible();
    expect(submit()).toBeDisabled();
    const before = requests.length;
    await user.click(await picker());
    await user.click(await screen.findByRole("option", { name: "Bakery" }));
    await waitFor(() => expect(submit()).toBeEnabled());
    // The choice belongs to this audit: it starts no sync, no consent and no new read.
    expect(requests.slice(before)).toEqual([]);
    expect(mutate).not.toHaveBeenCalled();
    await user.click(submit());
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(sent().analyticsPropertyId).toBe(BAKERY.id);
  });

  it.each([false, true])(
    "sends no property after the reader opts out (monitor: %s)",
    async (monitor) => {
      const { user, picker, submit } = open(
        withSavedProperty(seoTestWorkspace(), EXAMPLE.id),
        monitor,
      );
      await user.click(await picker());
      await user.click(
        await screen.findByRole("option", { name: copy.without }),
      );
      await waitFor(() => expect(submit()).toBeEnabled());
      await user.click(submit());
      await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
      expect(sent()).not.toHaveProperty("analyticsPropertyId");
      expect(sent()).not.toHaveProperty("requireAnalytics");
      expect(sent().includePropertyTotals).toBe(true);
    },
  );

  it("keeps the saved property over a better name", async () => {
    const { picker } = open(withSavedProperty(seoTestWorkspace(), BAKERY.id));
    expect(await picker()).toHaveTextContent("Bakery");
  });

  it("waits for a decision when the list fails, and never calls that disconnected", async () => {
    google.properties = null;
    const { dialog, user, submit } = open();
    expect(await dialog.findByText(copy.list)).toBeVisible();
    expect(dialog.queryByText(copy.notConnected)).toBeNull();
    expect(submit()).toBeDisabled();
    await user.click(dialog.getByRole("checkbox", { name: copy.without }));
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(sent()).not.toHaveProperty("analyticsPropertyId");
  });

  it("lets the reader go on while the check hangs, and never puts the property back", async () => {
    let answer = () => {};
    google.wait = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { dialog, user, picker, submit } = open();
    expect(dialog.getByText(copy.checking)).toBeVisible();
    expect(submit()).toBeDisabled();
    await user.click(dialog.getByRole("checkbox", { name: copy.without }));
    await waitFor(() => expect(submit()).toBeEnabled());
    answer();
    expect(await picker()).toHaveTextContent(copy.without);
    await user.click(submit());
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(sent()).not.toHaveProperty("analyticsPropertyId");
  });

  it("does not hold up an audit without a connection, and drops the saved property", async () => {
    google = { status: "not_connected", properties: null };
    const { dialog, user, submit } = open(
      withSavedProperty(seoTestWorkspace(), EXAMPLE.id),
    );
    expect(await dialog.findByText(copy.notConnected)).toBeVisible();
    expect(
      dialog.getAllByRole("button", {
        name: messages.App.Seo.statistics.title,
      }),
    ).toHaveLength(1);
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(sent()).not.toHaveProperty("analyticsPropertyId");
  });

  it.each([
    ["not_connected", [], copy.notConnected],
    ["connected", [], copy.chooseSite],
    ["connected", [{ report: { provider: "plausible" } }], null],
    // An unread choice is no claim that there is none.
    ["connected", null, null],
  ])(
    "says what the audit misses without Google Analytics (Plausible: %s, sites: %j)",
    async (status, saved, text) => {
      google.status = "not_connected";
      plausible = status;
      choices = saved;
      const { dialog, submit } = open();
      await waitFor(() => expect(submit()).toBeEnabled());
      await waitFor(() => expect(client.isFetching()).toBe(0));
      for (const said of [copy.notConnected, copy.chooseSite])
        expect(dialog.queryAllByText(said)).toHaveLength(said === text ? 1 : 0);
    },
  );

  it("asks for a site again when the source gets another key", async () => {
    google.status = "not_connected";
    plausible = "connected";
    choices = [{ report: { provider: "plausible" } }];
    const { dialog, submit } = open();
    await waitFor(() => expect(submit()).toBeEnabled());
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(dialog.queryByText(copy.chooseSite)).toBeNull();
    // Core keeps no choice of the old key.
    plausibleKey = "b";
    choices = [];
    await act(() =>
      client.invalidateQueries({
        predicate: ({ queryKey }) => queryKey.includes("plausible"),
      }),
    );
    expect(await dialog.findByText(copy.chooseSite)).toBeVisible();
  });

  it("asks again when another Google account is connected", async () => {
    google.properties = [BAKERY, STAGING];
    const { user, picker, submit } = open();
    await user.click(await picker());
    await user.click(await screen.findByRole("option", { name: "Bakery" }));
    await waitFor(() => expect(submit()).toBeEnabled());
    google = { ...google, connectionVersion: "v2" };
    await act(() => client.invalidateQueries({ queryKey: ["seo-connection"] }));
    await waitFor(async () =>
      expect(await picker()).toHaveTextContent("Choose a property"),
    );
    expect(submit()).toBeDisabled();
  });

  it("reads the property the reader picks in the Google connections", async () => {
    google.properties = [EXAMPLE, BAKERY];
    const { dialog, user, picker, submit } = open();
    expect(await picker()).toHaveTextContent(/^example$/);
    google = { ...google, status: "not_connected" };
    await act(() => client.invalidateQueries({ queryKey: ["seo-connection"] }));
    await user.click(await dialog.findByRole("button", { name: SETTINGS }));
    google = { ...google, status: "connected" };
    await act(() => client.invalidateQueries({ queryKey: ["seo-connection"] }));
    await user.click(
      await screen.findByRole("combobox", {
        name: messages.App.Seo.statistics.property,
      }),
    );
    await user.click(await screen.findByRole("option", { name: "Bakery" }));
    await user.click(
      screen.getByRole("button", {
        name: messages.App.Seo.analysis.backToAudit,
      }),
    );
    expect(await picker()).toHaveTextContent("Bakery");
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(sent().analyticsPropertyId).toBe(BAKERY.id);
  });

  it("sends no property for focus pages of two sites, and says why", async () => {
    const data = withSavedProperty(seoTestWorkspace(), EXAMPLE.id);
    addPage(data, "9b4c4f0e-3f64-4a52-93f6-0d6a4a3e5a11", "https://other.com/");
    const { dialog, user, submit } = open(data);
    // One focus page is one site: its own property is matched, and the saved one of both sites is not trusted.
    expect(await dialog.findByText(/^Matched to example\.com\./)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: /^Main pages?/ }));
    await user.click(
      await screen.findByRole("option", { name: /Home/, checked: false }),
    );
    await user.keyboard("{Escape}");
    expect(await dialog.findByText(copy.sites)).toBeVisible();
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    expect(sent().primaryPageIds).toHaveLength(2);
    expect(sent()).not.toHaveProperty("analyticsPropertyId");
  });

  it.each([false, true])(
    "stays open after Core cannot read the property, and sends the next decision (monitor: %s)",
    async (monitor) => {
      mutate.mockResolvedValueOnce({
        ok: false,
        error: {
          code: "CONFLICT",
          kind: CORE_API_ERROR_KINDS.SEO_GA4_UNAVAILABLE,
        },
      });
      const { dialog, user, picker, submit } = open(undefined, monitor);
      await picker();
      await waitFor(() => expect(submit()).toBeEnabled());
      await user.click(submit());
      expect(await dialog.findByRole("alert")).toHaveTextContent(copy.refused);
      expect(await picker()).toHaveTextContent("Choose a property");
      expect(submit()).toBeDisabled();
      expect(mutate).toHaveBeenCalledOnce();
      await user.click(await picker());
      await user.click(
        await screen.findByRole("option", { name: copy.without }),
      );
      await waitFor(() => expect(submit()).toBeEnabled());
      await user.click(submit());
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
      expect(sent(1)).not.toHaveProperty("requireAnalytics");
      expect(sent(1).idempotencyKey).not.toBe(sent(0).idempotencyKey);
    },
  );

  it("leaves both Google sources out of a limited audit", async () => {
    mutate.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "CONFLICT",
        kind: CORE_API_ERROR_KINDS.SEO_GSC_UNAVAILABLE,
      },
    });
    const { user, picker, submit } = open();
    await picker();
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    expect(
      await screen.findByText(/and all Google Analytics data\.$/),
    ).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Start limited audit" }),
    );
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    expect(sent(0).analyticsPropertyId).toBe(EXAMPLE.id);
    expect(sent(1).allowLimitedAudit).toBe(true);
    expect(sent(1)).not.toHaveProperty("analyticsPropertyId");
    expect(sent(1)).not.toHaveProperty("requireAnalytics");
  });
});
