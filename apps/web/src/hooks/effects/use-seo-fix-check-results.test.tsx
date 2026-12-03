import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../messages/en.json";
import type { SeoFixCheckReceipt } from "../../app/(app)/seo/components/seo-action-check-model";
import {
  seoTestObservation,
  seoTestWorkspace,
} from "../../app/(app)/seo/components/seo-test-fixture";
import { useSeoFixCheckResults } from "./use-seo-fix-check-results";

vi.mock("sonner", () => ({
  toast: { dismiss: vi.fn(), info: vi.fn(), success: vi.fn() },
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function wrapper({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {children}
    </NextIntlClientProvider>
  );
}

function fixture() {
  const before = seoTestWorkspace();
  const source = seoTestObservation(before);
  const analysis = {
    id: "accepted",
    kind: "page_check" as const,
    taskId: "task",
    status: "requested" as const,
    createdAt: new Date("2026-01-04T12:00:00Z"),
    scopeVersion: before.scope.version,
    pageIds: before.scope.pageIds,
  };
  const receipt: SeoFixCheckReceipt = {
    analysis,
    source,
    action: { id: "action", observationId: source.id, title: "Add a title" },
    findings: [{ pageUrl: before.pages[0].url, rowId: "O-02", device: null }],
    pageId: before.pages[0].id,
    selection: JSON.stringify([
      before.projectId,
      before.auditId,
      before.scope.id,
      before.scope.version,
      before.scope.pageIds,
      null,
      null,
    ]),
  };
  const after = {
    ...before,
    observations: [
      {
        ...source,
        id: "new",
        sourceTaskId: "task",
        observedAt: new Date("2026-01-05T12:00:00Z"),
      },
    ],
  };
  return { before, after, receipt };
}

it("shows one neutral result after the dialog's check is stored", () => {
  const { before, after, receipt } = fixture();
  const { result, rerender } = renderHook(
    ({ data }: { data: ProjectSeoWorkspace }) =>
      useSeoFixCheckResults(data, "viewer"),
    { initialProps: { data: before }, wrapper },
  );
  act(() => result.current(receipt));
  expect(toast.info).not.toHaveBeenCalled();
  rerender({ data: after });
  rerender({ data: { ...after } });
  expect(toast.info).toHaveBeenCalledExactlyOnceWith(
    "Page recheck completed.",
    { id: receipt.analysis.id },
  );
  expect(toast.success).not.toHaveBeenCalled();
});

it("does not show a previous viewer's result", () => {
  const { before, after, receipt } = fixture();
  const { result, rerender } = renderHook(
    ({ data, viewer }) => useSeoFixCheckResults(data, viewer),
    { initialProps: { data: before, viewer: "viewer" }, wrapper },
  );
  act(() => result.current(receipt));
  rerender({ data: after, viewer: "other-viewer" });
  expect(toast.info).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
});

it.each(["viewer change", "unmount"] as const)(
  "dismisses a delivered toast on %s",
  (event) => {
    const { before, after, receipt } = fixture();
    const { result, rerender, unmount } = renderHook(
      ({ data, viewer }) => useSeoFixCheckResults(data, viewer),
      { initialProps: { data: before, viewer: "viewer" }, wrapper },
    );
    act(() => result.current(receipt));
    rerender({ data: after, viewer: "viewer" });
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).not.toHaveBeenCalled();
    if (event === "unmount") unmount();
    else rerender({ data: after, viewer: "other-viewer" });
    expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith(receipt.analysis.id);
  },
);

it("shows a result for each of two fix checks started before either is stored", () => {
  const { before, after, receipt } = fixture();
  const second: SeoFixCheckReceipt = {
    ...receipt,
    analysis: { ...receipt.analysis, id: "accepted-second", taskId: "task-2" },
  };
  const { result, rerender } = renderHook(
    ({ data }: { data: ProjectSeoWorkspace }) =>
      useSeoFixCheckResults(data, "viewer"),
    { initialProps: { data: before }, wrapper },
  );
  act(() => result.current(receipt));
  act(() => result.current(second));
  rerender({ data: after });
  rerender({
    data: {
      ...after,
      observations: [
        ...after.observations,
        { ...after.observations[0], id: "new-2", sourceTaskId: "task-2" },
      ],
    },
  });
  expect(
    vi.mocked(toast.info).mock.calls.map(([, options]) => options),
  ).toEqual([{ id: receipt.analysis.id }, { id: second.analysis.id }]);
  expect(toast.dismiss).not.toHaveBeenCalled();
});
