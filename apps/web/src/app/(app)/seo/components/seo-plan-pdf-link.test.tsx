import type { TaskFile } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoPlanPdfLink } from "./seo-plan-pdf-link";
import { seoTestWorkspace } from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const { getTaskById } = vi.hoisted(() => ({ getTaskById: vi.fn() }));
vi.mock("@/lib/clients/core.browser.client", () => ({
  coreClient: { getTaskById },
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { user: { id: "owner" }, session: { activeOrganizationId: "org" } },
    isPending: false,
  }),
}));
afterEach(() => vi.resetAllMocks());

const TASK = "audit-task";
function file(ext: string, mimeType: string): TaskFile {
  const coworker = { id: "seo", name: "SEO", slug: "seo" };
  const name = `seo-report-${TASK}.${ext}`;
  return {
    id: `${TASK}-${ext}`,
    taskId: TASK,
    name,
    mimeType,
    fileUrl: `https://store.public.blob.vercel-storage.com/tasks/${TASK}/${name}`,
    size: 100,
    status: "READY",
    origin: "USER_UPLOAD",
    sourceUrl: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    uploader: { type: "coworker", id: coworker.id, coworker },
  };
}
function taskWith(files: TaskFile[]) {
  return { data: { id: TASK, assigneeId: "seo", files } };
}
function renderLink(files: TaskFile[] | null) {
  if (files) getTaskById.mockResolvedValue(taskWith(files));
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { gcTime: Number.POSITIVE_INFINITY },
            mutations: { gcTime: Number.POSITIVE_INFINITY },
          },
        })
      }
    >
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoPlanPdfLink
          model={
            {
              data: seoTestWorkspace(),
              pending: false,
              execute: vi.fn(),
            } as unknown as SeoWorkspaceModel
          }
          taskId={TASK}
          observedAt={new Date("2026-11-01T16:35Z")}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

it("links the audit's PDF from the files of its Task as a compact ghost action with full accessible name", async () => {
  renderLink([
    file("json", "application/json"),
    file("pdf", "application/pdf"),
  ]);
  const link = await screen.findByRole("link", { name: "Open full audit PDF" });
  expect(link).toHaveTextContent("Audit PDF");
  expect(link).toHaveAttribute(
    "href",
    `https://store.public.blob.vercel-storage.com/tasks/${TASK}/seo-report-${TASK}.pdf`,
  );
  // Keep primary emphasis for sending in chat rather than opening the PDF.
  expect(link.className).not.toContain("bg-primary");
  expect(link.className).toContain("hover:bg-accent");
});

it("says the check has no PDF when its Task has none", async () => {
  renderLink([file("json", "application/json")]);
  expect(
    await screen.findByText(messages.App.Seo.planMessage.pdfMissing),
  ).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
});

it("waits with a busy button, and offers a retry when the files do not load", async () => {
  const user = userEvent.setup();
  getTaskById.mockRejectedValueOnce(new Error("network"));
  renderLink(null);
  expect(
    screen.getByRole("button", { name: "Open full audit PDF" }),
  ).toHaveAttribute("aria-busy", "true");
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(messages.App.Seo.reportFiles.failed);
  expect(alert.className).toContain("text-destructive");
  getTaskById.mockResolvedValue(taskWith([file("pdf", "application/pdf")]));
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("link", { name: "Open full audit PDF" }),
  ).toBeVisible();
});
