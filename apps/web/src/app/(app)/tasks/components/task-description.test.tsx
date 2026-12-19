import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TaskDescription } from "./task-description";

describe("TaskDescription", () => {
  it("shows no description when it only repeats the Task name", () => {
    render(
      <TaskDescription
        title="Description"
        name="Draft a welcome post"
        description=" Draft a welcome post "
      />,
    );

    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.queryByText("Draft a welcome post")).toBeNull();
  });
});
