import { beforeEach, describe, expect, it, vi } from "vitest";

const { getArchivedTaskMock } = vi.hoisted(() => ({
  getArchivedTaskMock: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
  getFormatter: async () => ({ dateTime: () => "Nov 4, 2026" }),
}));
vi.mock("@/lib/services/task.service", () => ({
  taskService: { getArchivedTask: getArchivedTaskMock },
}));

import { generateMetadata } from "./page";

describe("ArchivedTaskPage metadata", () => {
  beforeEach(() => {
    getArchivedTaskMock.mockReset();
  });

  it("titles the page with the task's name as plain text", async () => {
    getArchivedTaskMock.mockResolvedValue({ name: "**Spring** menu" });

    await expect(
      generateMetadata({ params: Promise.resolve({ taskId: "task-1" }) }),
    ).resolves.toEqual({ title: "Spring menu" });
    expect(getArchivedTaskMock).toHaveBeenCalledWith("task-1");
  });

  it("falls back to the Archived title when the task is missing", async () => {
    getArchivedTaskMock.mockResolvedValue(null);

    await expect(
      generateMetadata({ params: Promise.resolve({ taskId: "gone" }) }),
    ).resolves.toEqual({ title: "title" });
  });
});
