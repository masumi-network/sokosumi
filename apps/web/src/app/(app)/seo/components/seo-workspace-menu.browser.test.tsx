import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import english from "../../../../../messages/en.json";
import { SEO_TEST_AUDIT, seoTestWorkspace } from "./seo-test-fixture";
import { SeoWorkspaceMenu } from "./seo-workspace-menu";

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

async function openAuditGithub() {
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
    .element(page.getByText(/GitHub access is not configured/))
    .toBeVisible();
  expect(
    page.getByRole("button", { name: "Allow read access" }).elements(),
  ).toHaveLength(0);
});
