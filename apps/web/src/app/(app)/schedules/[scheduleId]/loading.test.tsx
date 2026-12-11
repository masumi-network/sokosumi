import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

import TaskScheduleDetailLoading from "./loading";

describe("TaskScheduleDetailLoading", () => {
  it("announces loading and hides the placeholders", async () => {
    render(await TaskScheduleDetailLoading());

    expect(screen.getByRole("status")).toHaveTextContent("loading");
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });
});
