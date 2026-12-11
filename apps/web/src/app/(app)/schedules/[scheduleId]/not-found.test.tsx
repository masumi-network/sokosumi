import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import TaskScheduleNotFound from "./not-found";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), back: vi.fn() }),
}));

describe("TaskScheduleNotFound", () => {
  it("keeps the boundary synchronous (async breaks PPR resume, SOK-1080)", () => {
    expect(TaskScheduleNotFound.constructor.name).toBe("Function");
  });

  it("says the schedule is gone and leads back to the schedules", () => {
    render(<TaskScheduleNotFound />);

    expect(screen.getByRole("heading", { name: "title" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "back" })).toHaveAttribute(
      "href",
      "/schedules",
    );
  });
});
