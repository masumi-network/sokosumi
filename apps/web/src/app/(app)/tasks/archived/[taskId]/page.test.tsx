import { render, screen } from "@testing-library/react";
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

vi.mock("./archived-task-back-link", () => ({
  ArchivedTaskBackLink: () => null,
}));
vi.mock("./archived-task-restore-button", () => ({
  ArchivedTaskRestoreButton: () => null,
}));
vi.mock("@/app/tasks/components/task-description", () => ({
  TaskDescription: () => null,
}));
vi.mock("@/app/tasks/components/task-status-badge", () => ({
  TaskStatusBadge: () => null,
}));

import ArchivedTaskPage, { generateMetadata } from "./page";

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

describe("ArchivedTaskPage heading", () => {
  it("focuses the task's heading, with a ring that hugs its words", async () => {
    getArchivedTaskMock.mockResolvedValue({
      id: "task-1",
      identifier: "SOK-1",
      name: "Spring menu",
      status: "DRAFT",
      description: null,
      project: null,
      archivedAt: null,
    });
    const boundary = ArchivedTaskPage({
      params: Promise.resolve({ taskId: "task-1" }),
    });
    const content = boundary.props.children;
    render(await content.type(content.props));

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("SOK-1Spring menu");
    expect(heading).toHaveFocus();
    // A ring wider than the title reads as an editable field.
    expect(heading).toHaveClass("w-fit");
  });
});
