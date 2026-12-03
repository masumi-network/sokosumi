import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ConnectionsPageSkeleton } from "./connections-loading-view";

describe("ConnectionsPageSkeleton", () => {
  it("renders the toolbar and rows", () => {
    render(<ConnectionsPageSkeleton />);

    expect(screen.getByTestId("connections-loading")).toBeTruthy();
    expect(screen.getAllByTestId("connections-loading-row")).toHaveLength(6);
  });
});
