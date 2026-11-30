import type { PublicSharedProject } from "@sokosumi/core-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SharedProjectView } from "./shared-project-view";

vi.mock("next-intl/server", () => ({
  getFormatter: vi.fn(async () =>
    (await import("@/test/intl-formatter")).createTestFormatter(),
  ),
  getTranslations: vi.fn(
    async () => (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  ),
}));

const project = {
  name: "Spring launch",
  taskCount: 2,
  doneTaskCount: 1,
  tasks: [
    {
      id: "t1",
      name: "Homepage copy",
      status: "COMPLETED",
      dueOn: "2026-12-04",
      updatedAt: new Date(),
    },
    {
      id: "t2",
      name: "Launch post",
      status: "DRAFT",
      dueOn: null,
      updatedAt: new Date(),
    },
  ],
} as PublicSharedProject;

describe("SharedProjectView", () => {
  it("lists each Task with its status and due day, and counts finished ones", async () => {
    render(await SharedProjectView({ project }));

    expect(
      screen.getByRole("heading", { name: "Spring launch" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('progress {"done":1,"total":2}'),
    ).toBeInTheDocument();
    const [first, second] = screen.getAllByRole("listitem");
    expect(within(first).getByText("Homepage copy")).toBeInTheDocument();
    expect(first.querySelector("time")).toHaveAttribute(
      "dateTime",
      "2026-12-04",
    );
    expect(within(second).getByText("none")).toBeInTheDocument();
    expect(screen.queryByText(/^limited/)).not.toBeInTheDocument();
  });

  it("counts every Task and says so when the list stops early", async () => {
    render(
      await SharedProjectView({
        project: { ...project, taskCount: 501, doneTaskCount: 120 },
      }),
    );

    expect(
      screen.getByText('progress {"done":120,"total":501}'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('limited {"shown":2,"total":501}'),
    ).toBeInTheDocument();
  });

  it("says when there is nothing to show", async () => {
    render(
      await SharedProjectView({
        project: { name: "Empty", taskCount: 0, doneTaskCount: 0, tasks: [] },
      }),
    );

    expect(screen.getByText("empty")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});
