import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordOpen } from "@/hooks/use-recent-opens";

function translate(key: string): string {
  return key;
}

vi.mock("next-intl", () => ({
  useTranslations: () => translate,
  useFormatter: () => ({ dateTime: (at: Date) => at.toISOString() }),
}));
vi.mock("@/components/short-time-ago", () => ({
  ShortTimeAgo: ({ at }: { at: Date }) => <>{at.toISOString()}</>,
}));

import { HomeContinue } from "./home-continue.client";

const scope = { userId: "user-1", organizationId: "org-1" };
const now = new Date(Date.UTC(2026, 11, 6, 12));

beforeEach(() => {
  localStorage.clear();
});
afterEach(cleanup);

describe("HomeContinue", () => {
  it("shows nothing before the reader opens anything", () => {
    const { container } = render(<HomeContinue {...scope} now={now} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("links each opened item to its page, newest first", () => {
    recordOpen({ kind: "document", id: "d1", name: "Launch plan" }, scope);
    recordOpen({ kind: "table", id: "t1", name: "Leads" }, scope);
    recordOpen({ kind: "file", id: "f1", name: "logo.png" }, scope);

    render(<HomeContinue {...scope} now={now} />);

    expect(
      screen.getByRole("heading", { name: "continue" }),
    ).toBeInTheDocument();
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/drive/files/f1",
      "/tables/t1",
      "/documents/d1",
    ]);
    expect(links[1]).toHaveTextContent("Leads");
    expect(links[1]).toHaveTextContent("continueKind.table");
  });

  it("marks a file with its file-type icon, as Files Recents does", () => {
    recordOpen({ kind: "file", id: "f1", name: "deck.pdf" }, scope);

    render(<HomeContinue {...scope} now={now} />);

    // The file-type icon prints the extension on the page glyph.
    expect(
      screen.getByRole("link").querySelector("svg text")?.textContent,
    ).toBe("pdf");
  });

  it("leaves out another workspace's opens", () => {
    recordOpen(
      { kind: "document", id: "d2", name: "Other" },
      { ...scope, organizationId: "org-2" },
    );

    const { container } = render(<HomeContinue {...scope} now={now} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("appears as soon as the reader opens something", () => {
    render(<HomeContinue {...scope} now={now} />);

    act(() => {
      recordOpen({ kind: "table", id: "t1", name: "Leads" }, scope);
    });

    expect(screen.getByRole("link", { name: /Leads/ })).toHaveAttribute(
      "href",
      "/tables/t1",
    );
  });
});
