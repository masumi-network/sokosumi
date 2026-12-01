import { expect, it, vi } from "vitest";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/app/projects/actions", () => ({ loadMoreProjects: load }));

import { loadDestinations } from "./task-schedule-copy-project-picker";

it("retains shared project fields in picker pages and omits Network counts", async () => {
  const project = {
    id: "project",
    name: "Project",
    logo: null,
    workspaceId: "workspace",
    cmo: false,
    closingAt: null,
    closedAt: null,
    jobCount: 7,
  };
  load.mockResolvedValue({ projects: [project], nextCursor: "cursor" });
  const result = await loadDestinations(
    { stateIndex: 0, cursor: null },
    "",
    null,
    ["workspace", null, "user"],
    new AbortController().signal,
  );
  expect(result).toEqual({
    projects: [{ id: "project", name: "Project", logo: null }],
    next: { stateIndex: 0, cursor: "cursor" },
  });
  expect(result.projects[0]).not.toHaveProperty("jobCount");
});
