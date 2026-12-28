import type { AdminSeoAlerts } from "@sokosumi/core-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  createFormatter,
  createTranslator,
  type Messages,
  NextIntlClientProvider,
} from "next-intl";
import { expect, it, vi } from "vitest";
import messages from "@/messages/en.json";
import { SeoAuditBillingDetail } from "./seo-audit-billing-detail";
import {
  type AuditTimeline,
  waterfallModel,
} from "./seo-audit-waterfall-model";
import { downloadStep } from "./seo-step-download";

const download = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
vi.mock("@/lib/files-archive", () => ({ saveBlob: save }));
const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions/admin-seo-alerts/action", () => ({
  readAdminSeoAuditTimelineAction: read,
  readAdminSeoAuditStepAction: download,
}));

const timeline: AuditTimeline = {
  omitted: 0,
  spans: [
    {
      step: "business.renderPrices",
      snapshot: "7",
      startMs: 89000,
      endMs: 174000,
      input: { urls: ["https://example.com/pricing"] },
      results: { pages: 1, amounts: ["$29", "$79", "$199"] },
    },
    { step: "structure", startMs: 0, endMs: 89000 },
    { step: "listings", startMs: 12000, endMs: 81000 },
    {
      step: "business.askPrice",
      startMs: 89000,
      endMs: 142000,
      model: "openai/gpt-5",
      provider: "openai",
      inputTokens: 829,
      outputTokens: 75,
      attempt: 1,
      cacheTokens: 64,
      microUsd: 4200,
      results: { links: 3 },
    },
    { step: "business.ask", startMs: 174000, endMs: 200000 },
  ],
};

function billing(hasTimeline = false) {
  const t = createTranslator<Messages, "App.Admin.SeoAlerts">({
    locale: "en",
    messages,
    namespace: "App.Admin.SeoAlerts",
  });
  const format = createFormatter({ locale: "en", timeZone: "UTC" });
  const row: AdminSeoAlerts["billing"][number] = {
    id: "example-run",
    auditId: "example-audit",
    workspaceId: null,
    projectId: null,
    taskId: null,
    workspaceName: null,
    workspaceOrganizationSlug: null,
    workspaceUserId: null,
    auditName: null,
    siteUrl: null,
    at: new Date(),
    status: "settled",
    approvedMaxCredits: null,
    attemptedCredits: null,
    dataBudgetUsd: 3,
    chargedCredits: 500,
    cost: {
      version: 1,
      gatewayMicroUsd: 125000,
      directModelMicroUsd: 0,
      dataForSeoMicroUsd: 2000000,
      otherApiMicroUsd: 0,
    },
    hasTimeline,
    costDetail: {
      version: 1,
      models: [],
      steps: [],
      dataForSeo: [],
    },
  };
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoAuditBillingDetail
        row={row}
        dollars={(n) =>
          format.number(n / 1000000, { style: "currency", currency: "USD" })
        }
        t={t}
        format={format}
      />
    </NextIntlClientProvider>
  );
}

function expand(label: string) {
  const target = screen
    .getAllByText(label)
    .find((row) => row.closest("summary"))!;
  fireEvent.click(target.closest("summary")!);
}

it("shows saved inputs, outcomes and actual overlaps on one time axis beside costs", async () => {
  const { rerender } = render(billing());
  expect(screen.queryByText("Audit waterfall")).toBeNull();
  read.mockResolvedValue({ ok: true, value: timeline });
  rerender(billing(true));
  expect(read).not.toHaveBeenCalled();
  expand("Audit waterfall");
  await screen.findByText("Pricing pages");
  expect(read).toHaveBeenCalledWith({ id: "example-run" });
  const { rows } = waterfallModel(timeline);
  expect(rows[2].left).toBe(44.5);
  expect(rows[2].width).toBe(42.5);
  expect(rows[3].left).toBe(rows[2].left);
  expand("Pricing pages");
  expect(await screen.findByText("https://example.com/pricing")).toBeVisible();
  expect(screen.getByText("$79")).toBeVisible();
  expect(
    screen.getByText("Ran in parallel with").parentElement?.textContent,
  ).toBe("Ran in parallel with Evaluate pricing links");
  expand("Evaluate pricing links");
  expect(await screen.findByText("openai/gpt-5")).toBeVisible();
  expect(screen.getByText("829")).toBeVisible();
  expect(download).not.toHaveBeenCalled();
  const button = screen.getByRole("button", {
    name: "Download snapshot (JSON)",
  });
  const data = {
    input: ["https://example.com/pricing"],
    output: { text: "Enterprise $199" },
    partial: true,
  };
  const record = {
    port: "search.console",
    output: {
      rows: [
        {
          keys: ["[2026]", "https://example.com/?lang=de"],
          clicks: 2,
          impressions: 14,
        },
      ],
    },
  };
  const page = { snapshotId: "abc", totalRecords: 2, partial: false };
  download
    .mockResolvedValueOnce({ ok: true, value: { json: JSON.stringify(data) } })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        json: JSON.stringify({
          ...page,
          offset: 0,
          records: [record],
          partial: true,
          batchPartial: false,
          nextOffset: 1,
        }),
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        json: JSON.stringify({
          ...page,
          offset: 1,
          records: [{ port: "page.raw" }],
        }),
      },
    })
    .mockResolvedValueOnce({ ok: false });
  fireEvent.click(button);
  await screen.findByText(/This recording is incomplete/);
  expect(download).toHaveBeenCalledWith({ id: "example-run", index: 0 });
  expect(save).toHaveBeenCalledWith(
    expect.any(Blob),
    "seo-audit-example-run-step-1.json",
  );
  expect(JSON.parse(await save.mock.calls[0][0].text())).toEqual(data);
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(download).toHaveBeenLastCalledWith({
    id: "example-run",
    index: 0,
    offset: 1,
  });
  expect(JSON.parse(await save.mock.calls[1][0].text()).records).toEqual([
    record,
    { port: "page.raw" },
  ]);
  expect(screen.queryByText(/This recording is incomplete/)).toBeNull();
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await screen.findByText(/Snapshot unavailable/);
  expect(save).toHaveBeenCalledTimes(2);
});

it("never saves a partial file if a continuation belongs to another run or ends early", async () => {
  const part = { index: 5, snapshotId: "one", totalRecords: 3, records: [{}] };
  for (const tail of [
    { ...part, offset: 1 },
    { ...part, offset: 1, records: [{}, {}], snapshotId: "two" },
    { ...part, offset: 0, nextOffset: 1 },
  ]) {
    const read = vi
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({ ...part, offset: 0, nextOffset: 1 }),
      )
      .mockResolvedValueOnce(JSON.stringify(tail));
    await expect(downloadStep(read)).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(2);
  }
  await expect(
    downloadStep(async () => JSON.stringify({ ...part, offset: 0 })),
  ).rejects.toThrow();
});
