import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AgentVendor } from "./agent-vendor";

describe("AgentVendor", () => {
  it("shows the name when the logo cannot load, so the author line is never empty", () => {
    render(
      <AgentVendor
        logo="https://c-ipfs-gw.nmkr.io/ipfs/missing"
        label="by Nuauth"
        alt="Logo of the company behind Knight"
        size="sm"
      />,
    );

    fireEvent.error(screen.getByAltText("Logo of the company behind Knight"));

    expect(screen.getByText("by Nuauth")).toBeInTheDocument();
    expect(
      screen.queryByAltText("Logo of the company behind Knight"),
    ).not.toBeInTheDocument();
  });

  it("recovers when a valid logo prop replaces a previously failed logo", () => {
    const { rerender } = render(
      <AgentVendor
        logo="https://c-ipfs-gw.nmkr.io/ipfs/missing"
        label="by Nuauth"
        alt="Vendor logo"
        size="sm"
      />,
    );

    fireEvent.error(screen.getByAltText("Vendor logo"));
    expect(screen.getByText("by Nuauth")).toBeInTheDocument();

    rerender(
      <AgentVendor
        logo="https://c-ipfs-gw.nmkr.io/ipfs/valid"
        label="by Nuauth"
        alt="Vendor logo"
        size="sm"
      />,
    );

    expect(screen.getByAltText("Vendor logo")).toBeInTheDocument();
  });
});
