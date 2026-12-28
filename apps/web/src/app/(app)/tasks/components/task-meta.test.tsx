import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TaskWithCoworker } from "@/app/tasks/types/task-board";

import { TaskMetaDetails } from "./task-meta";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) =>
    key === "noAssignee" ? "Unassigned" : key,
}));

vi.mock("@/lib/utils/datetime.client", () => ({
  useLocalizedDateTime: () => ({
    formatShortDate: () => "Mar 1",
  }),
}));

function buildMetaProps(
  overrides: Partial<{
    assignee: TaskWithCoworker["assignee"];
    participants: TaskWithCoworker["participants"];
    variant: "card" | "list";
  }> = {},
) {
  return {
    assignee: null,
    participants: [],
    commentsCount: 0,
    createdAt: "2026-03-01T00:00:00.000Z",
    variant: "card" as const,
    ...overrides,
  };
}

function participant(id: string, name: string) {
  return { id, name, image: null, kind: "user" as const };
}

const ada = participant("user-ada", "Ada");
const bea = participant("user-bea", "Bea");
const cy = participant("user-cy", "Cy");
const dee = participant("user-dee", "Dee");

describe("TaskMetaDetails", () => {
  it("shows a person outline named Unassigned when unassigned on cards", () => {
    render(
      <TaskMetaDetails
        {...buildMetaProps({
          assignee: null,
          variant: "card",
        })}
      />,
    );

    const unassigned = screen.getByRole("img", { name: "Unassigned" });
    expect(unassigned.querySelector("svg")).toBeInTheDocument();
    expect(screen.queryByText("?")).toBeNull();
  });

  it("shows a person outline named Unassigned when unassigned on list rows", () => {
    render(
      <TaskMetaDetails
        {...buildMetaProps({
          assignee: null,
          variant: "list",
        })}
      />,
    );

    const unassigned = screen.getByRole("img", { name: "Unassigned" });
    expect(unassigned.querySelector("svg")).toBeInTheDocument();
    expect(screen.queryByText("?")).toBeNull();
  });

  describe.each(["card", "list"] as const)("actor cluster on %s", (variant) => {
    it("shows three faces and a remainder of 2 for an assignee plus four participants", () => {
      render(
        <TaskMetaDetails
          {...buildMetaProps({
            assignee: { id: "cow-1", name: "Soko", kind: "coworker" },
            participants: [ada, bea, cy, dee],
            variant,
          })}
        />,
      );

      expect(screen.getAllByTestId("task-actor-face")).toHaveLength(3);
      expect(screen.getByText("+2")).toBeInTheDocument();
      expect(
        screen.getByRole("img", { name: "Soko, Ada, Bea, Cy, Dee" }),
      ).toBeInTheDocument();
    });

    it("omits the remainder for three or fewer faces", () => {
      render(
        <TaskMetaDetails
          {...buildMetaProps({
            assignee: { id: "cow-1", name: "Soko", kind: "coworker" },
            participants: [ada, bea],
            variant,
          })}
        />,
      );

      expect(screen.getAllByTestId("task-actor-face")).toHaveLength(3);
      expect(screen.queryByText(/^\+/)).toBeNull();
    });

    it("leads with the assignee and collapses a mentioned human assignee to one face", () => {
      render(
        <TaskMetaDetails
          {...buildMetaProps({
            assignee: { id: bea.id, name: "Bea", kind: "user" },
            participants: [ada, bea],
            variant,
          })}
        />,
      );

      expect(screen.getAllByTestId("task-actor-face")).toHaveLength(2);
      expect(screen.getByRole("img", { name: "Bea, Ada" })).toBeInTheDocument();
    });

    it("shows only mentioned faces when unassigned", () => {
      render(
        <TaskMetaDetails
          {...buildMetaProps({ participants: [ada], variant })}
        />,
      );

      expect(screen.getAllByTestId("task-actor-face")).toHaveLength(1);
      expect(screen.queryByText("?")).toBeNull();
      expect(screen.getByRole("img", { name: "Ada" })).toBeInTheDocument();
    });
  });
});
