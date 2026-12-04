import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DriveFileUploadError } from "@/lib/utils/drive-file-upload.client";

import { ScheduleResultsDocumentButton } from "./schedule-results-document-button";

const loadScheduleResultsMock = vi.fn();
const uploadDriveFileMock = vi.fn();
const pushMock = vi.fn();
const toastErrorMock = vi.fn();
const toastInfoMock = vi.fn();

vi.mock("@/lib/actions/task-schedule/results-action", () => ({
  loadScheduleResults: (...args: unknown[]) => loadScheduleResultsMock(...args),
}));

vi.mock("@/lib/utils/drive-file-upload.client", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/utils/drive-file-upload.client")
  >()),
  uploadDriveFile: (...args: unknown[]) => uploadDriveFileMock(...args),
}));

vi.mock("@/queries/drive", () => ({ invalidateDrive: async () => {} }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastErrorMock(...args),
    info: (...args: unknown[]) => toastInfoMock(...args),
  },
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${values.name} ${key}` : key,
  useFormatter: () => ({ dateTime: () => "4 Dec 2026" }),
}));

const SCHEDULE_ID = "01960001-0001-7001-8001-000000000042";
const RUN = {
  taskPath: "/tasks/a",
  name: "Weekly scan",
  finishedAt: "2026-12-04T09:00:00.000Z",
  result: "Three new competitors",
};

function clickSave() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ScheduleResultsDocumentButton
        scheduleId={SCHEDULE_ID}
        scheduleName="Weekly scan"
        activeOrganizationId="org-1"
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "saveResults" }));
}

describe("ScheduleResultsDocumentButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("saves the results to the workspace's Files and opens the Document", async () => {
    loadScheduleResultsMock.mockResolvedValue({ ok: true, value: [RUN] });
    uploadDriveFileMock.mockResolvedValue({ resourceId: "doc-1" });

    clickSave();

    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith("/documents/doc-1"),
    );
    expect(loadScheduleResultsMock).toHaveBeenCalledWith({
      scheduleId: SCHEDULE_ID,
    });
    const [file, store] = uploadDriveFileMock.mock.calls[0] as [File, unknown];
    expect(file.name).toBe("Weekly scan resultsDocumentTitle.md");
    expect(store).toEqual({ scope: "org", organizationId: "org-1" });
    const text = await file.text();
    expect(text).toContain("[resultsOpenTask](");
    expect(text).toContain("## 4 Dec 2026 · Weekly scan");
    expect(text).toContain("Three new competitors");
  });

  it("numbers the name when a file with it already exists", async () => {
    loadScheduleResultsMock.mockResolvedValue({ ok: true, value: [RUN] });
    uploadDriveFileMock
      .mockRejectedValueOnce(new DriveFileUploadError("duplicate", "taken"))
      .mockResolvedValueOnce({ resourceId: "doc-2" });

    clickSave();

    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith("/documents/doc-2"),
    );
    expect((uploadDriveFileMock.mock.calls[1]?.[0] as File).name).toBe(
      "Weekly scan resultsDocumentTitle (2).md",
    );
  });

  it("says so and saves nothing when no run has a result yet", async () => {
    loadScheduleResultsMock.mockResolvedValue({ ok: true, value: [] });

    clickSave();

    await waitFor(() =>
      expect(toastInfoMock).toHaveBeenCalledWith("resultsNone"),
    );
    expect(uploadDriveFileMock).not.toHaveBeenCalled();
  });

  it("says private runs stay out of shared Files and saves nothing", async () => {
    loadScheduleResultsMock.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHORIZED" },
    });

    clickSave();

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("resultsPrivate"),
    );
    expect(uploadDriveFileMock).not.toHaveBeenCalled();
  });

  it("shows an error when the results cannot be loaded", async () => {
    loadScheduleResultsMock.mockResolvedValue({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR" },
    });

    clickSave();

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("resultsFailed"),
    );
    expect(uploadDriveFileMock).not.toHaveBeenCalled();
  });
});
