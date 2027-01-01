import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import english from "../../../../../messages/en.json";
import { SEO_TEST_AUDIT, seoTestWorkspace } from "./seo-test-fixture";
import { SeoWorkspaceMenu } from "./seo-workspace-menu";

const query = vi.hoisted(() => new URLSearchParams());
vi.mock("next/navigation", () => ({ useSearchParams: () => query }));
vi.mock("@/lib/actions/seo/set-audit-archived", () => ({
  setSeoAuditArchivedAction: vi.fn(),
}));
vi.mock("./seo-report-files", () => ({ SeoReportFileSelection: vi.fn() }));
vi.mock("./use-seo-report-files", () => ({ useSeoReportFiles: vi.fn() }));

it("groups GitHub immediately below Analytics in the SEO menu", async () => {
  const data = seoTestWorkspace();
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={english}>
      <SeoWorkspaceMenu
        model={{ data, pending: false, execute: vi.fn(), setDialog: vi.fn() }}
        versions={[]}
        unavailable={false}
      />
    </NextIntlClientProvider>,
  );
  await page.getByRole("button", { name: "Manage SEO" }).click();
  const github = page.getByRole("menuitem", { name: "GitHub connection" });
  await expect.element(github).toBeVisible();
  expect(github.element().previousElementSibling).toBe(
    page.getByRole("menuitem", { name: "Analytics connections" }).element(),
  );
});

const connect = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions/soko-bot/action", () => ({
  connectSokoBotIntegrationAction: connect,
}));
const action = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions/seo-connections/action", () => ({
  seoGithubAction: action,
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { user: { id: "viewer" }, session: { activeOrganizationId: "org" } },
  }),
}));

it("requires explicit permission for the selected connection and lets the owner revoke just the audit", async () => {
  const accounts = [
    { id: "mine", personal: true, botName: "Tasky" },
    { id: "team", personal: false, botName: "Team" },
  ];
  const repository = "acme/private";
  action
    .mockResolvedValue({ ok: true, value: { accounts, grant: null } })
    .mockResolvedValueOnce({ ok: true, value: { accounts, grant: null } })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        accounts,
        grant: {
          id: "permission",
          repository,
          available: true,
          canRevoke: true,
        },
      },
    });
  await openAuditGithub();
  const personal = page.getByRole("radio", { name: "My personal connection" });
  await expect.element(personal).not.toBeChecked();
  await expect
    .element(
      page.getByRole("link", { name: "Manage GitHub accounts in Connections" }),
    )
    .toHaveAttribute("href", "/connections?provider=github");
  await page.getByRole("radio", { name: /Organization connection/ }).click();
  await page.getByRole("textbox", { name: "Repository" }).fill(repository);
  expect(action).toHaveBeenCalledTimes(1);
  await page.getByRole("button", { name: "Allow read access" }).click();
  await page.getByRole("button", { name: "Remove audit access" }).click();
  expect(action).toHaveBeenNthCalledWith(2, {
    viewerId: "viewer",
    organizationId: "org",
    auditId: SEO_TEST_AUDIT,
    change: { integrationId: "team", repository },
  });
  expect(action).toHaveBeenLastCalledWith(
    expect.objectContaining({ change: { revoke: "permission" } }),
  );
  await expect.element(personal).toBeVisible();
});

function renderAuditMenu() {
  const data = { ...seoTestWorkspace(), auditId: SEO_TEST_AUDIT };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={english}>
        <SeoWorkspaceMenu
          model={{ data, pending: false, execute: vi.fn(), setDialog: vi.fn() }}
          versions={[]}
          unavailable={false}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

it("returns from authorization to choose a repository without granting access automatically", async () => {
  action.mockClear().mockResolvedValueOnce({
    ok: true,
    value: { accounts: [{ id: "mine", personal: true }], grant: null },
  });
  query.set("connected", "github");
  query.set("auditId", SEO_TEST_AUDIT);
  try {
    renderAuditMenu();
    await expect
      .element(page.getByRole("textbox", { name: "Repository" }))
      .toBeVisible();
    expect(action).toHaveBeenCalledOnce();
    expect(action.mock.calls[0][0].change).toBeUndefined();
  } finally {
    query.delete("connected");
    query.delete("auditId");
  }
});

async function openAuditGithub() {
  renderAuditMenu();
  await page.getByRole("button", { name: "Manage SEO" }).click();
  await page.getByRole("menuitem", { name: "GitHub connection" }).click();
}

it("shows the setup requirement when no GitHub App is configured", async () => {
  action.mockResolvedValueOnce({
    ok: true,
    value: { accounts: [], githubAppConfigured: false, grant: null },
  });
  await openAuditGithub();
  await expect
    .element(page.getByText(/Only the Sokosumi team can enable it/))
    .toBeVisible();
  expect(
    page
      .getByRole("link", { name: "Manage GitHub accounts in Connections" })
      .elements(),
  ).toHaveLength(0);
  expect(
    page.getByRole("button", { name: "Connect GitHub" }).elements(),
  ).toHaveLength(0);
  expect(
    page.getByRole("button", { name: "Allow read access" }).elements(),
  ).toHaveLength(0);
});

it("starts a personal read-only connection from an audit without granting the audit access", async () => {
  const installUrl = "https://github.com/apps/reader/installations/new";
  action.mockClear().mockResolvedValueOnce({
    ok: true,
    value: { accounts: [], githubAppConfigured: true, grant: null, installUrl },
  });
  connect
    .mockClear()
    .mockResolvedValueOnce({ ok: false, error: { code: "UNAVAILABLE" } });
  await openAuditGithub();
  await expect
    .element(page.getByRole("link", { name: /Choose repositories on GitHub/ }))
    .toHaveAttribute("href", installUrl);
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await expect.element(page.getByText(/Couldn’t start/)).toBeVisible();
  expect(connect).toHaveBeenCalledOnce();
  const request = connect.mock.calls[0][0];
  expect(request.githubAccess).toBe("read_only");
  expect(request.provider).toBe("github");
  expect(request.botId).toBeUndefined();
  expect(new URL(request.returnUrl).searchParams.get("next")).toBe(
    `/seo?auditId=${SEO_TEST_AUDIT}&connected=github`,
  );
  expect(action).toHaveBeenCalledTimes(1);
});

it("points to personal setup when the viewer has no assistant", async () => {
  action.mockResolvedValueOnce({
    ok: true,
    value: {
      accounts: [],
      githubAppConfigured: true,
      grant: null,
      needsAssistant: true,
    },
  });
  await openAuditGithub();
  await expect
    .element(page.getByRole("link", { name: "Set up personal assistant" }))
    .toHaveAttribute("href", "/personal-assistant");
});

it("shows another member’s audit grant and connects only the viewer's personal GitHub", async () => {
  action.mockClear().mockResolvedValueOnce({
    ok: true,
    value: {
      accounts: [],
      grant: {
        shared: true,
        repository: "team/site",
        available: true,
        canRevoke: false,
      },
      managed: true,
    },
  });
  connect
    .mockClear()
    .mockResolvedValueOnce({ ok: false, error: { code: "UNAVAILABLE" } });
  await openAuditGithub();
  await expect.element(page.getByText("team/site")).toBeVisible();
  await expect.element(page.getByText(/Another member granted/)).toBeVisible();
  await expect
    .element(page.getByText(/This audit has read-only access/))
    .toBeVisible();
  await expect
    .element(page.getByText(/GitHub may give Composio write access/))
    .toBeVisible();
  expect(
    page.getByRole("button", { name: "Remove audit access" }).elements(),
  ).toHaveLength(0);
  expect(
    page.getByRole("textbox", { name: "Repository" }).elements(),
  ).toHaveLength(0);
  expect(
    page
      .getByRole("link", { name: "Manage GitHub accounts in Connections" })
      .elements(),
  ).toHaveLength(0);
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await expect.element(page.getByText(/Couldn’t start/)).toBeVisible();
  expect(connect.mock.calls[0][0]).toMatchObject({
    githubAccess: "managed_read_only",
    provider: "github",
    botId: undefined,
  });
  expect(action).toHaveBeenCalledTimes(1);
});
