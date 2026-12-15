import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordOpen } from "@/hooks/use-recent-opens";
import { TestQueryProvider } from "@/test/query-provider";

const fetchFileResource = vi.fn();
const getTable = vi.fn();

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
vi.mock("@/lib/utils/file-search.client", () => ({
  fetchFileResource: (input: unknown) => fetchFileResource(input),
}));
vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: { get: (id: string) => getTable(id) },
}));

import { HomeContinue } from "./home-continue.client";
import { joinTitles, titleRecentOpens } from "./home-continue-titles";

const scope = { userId: "user-1", organizationId: "org-1" };
const now = new Date(Date.UTC(2026, 11, 6, 12));
const notFound = () => Promise.reject(new Error("404 Not Found"));
const TITLES: Record<string, string> = {
  d1: "Launch plan.md",
  f1: "deck.pdf",
  t1: "Leads",
};

function renderContinue() {
  return render(
    <TestQueryProvider>
      <HomeContinue {...scope} now={now} />
    </TestQueryProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  fetchFileResource.mockImplementation(({ resourceId }) =>
    TITLES[resourceId]
      ? Promise.resolve({ displayName: TITLES[resourceId] })
      : notFound(),
  );
  getTable.mockImplementation((id: string) =>
    TITLES[id] ? Promise.resolve({ title: TITLES[id] }) : notFound(),
  );
});
afterEach(cleanup);

describe("HomeContinue", () => {
  it("shows nothing before the reader opens anything", () => {
    const { container } = renderContinue();

    expect(container).toBeEmptyDOMElement();
    expect(fetchFileResource).not.toHaveBeenCalled();
  });

  it("links each opened item to its page with its current title, newest first", async () => {
    recordOpen({ kind: "document", id: "d1" }, scope);
    recordOpen({ kind: "table", id: "t1" }, scope);
    recordOpen({ kind: "file", id: "f1" }, scope);

    renderContinue();

    expect(
      await screen.findByRole("heading", { name: "continue" }),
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

  it("reads files through the active workspace's store", async () => {
    recordOpen({ kind: "file", id: "f1" }, scope);

    renderContinue();

    await screen.findByRole("link");
    expect(fetchFileResource).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceId: "f1",
        store: { scope: "org", organizationId: "org-1" },
      }),
    );
  });

  it("leaves out an item the reader lost access to or that was deleted", async () => {
    recordOpen({ kind: "document", id: "d1" }, scope);
    recordOpen({ kind: "file", id: "revoked" }, scope);
    recordOpen({ kind: "table", id: "deleted" }, scope);

    renderContinue();

    expect(await screen.findByRole("link")).toHaveTextContent("Launch plan.md");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByText(/revoked|deleted/)).toBeNull();
  });

  it("shows nothing when every item is gone", async () => {
    recordOpen({ kind: "file", id: "revoked" }, scope);

    const { container } = renderContinue();

    await vi.waitFor(() => expect(fetchFileResource).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("marks a file with its file-type icon, as Files Recents does", async () => {
    recordOpen({ kind: "file", id: "f1" }, scope);

    renderContinue();

    // The file-type icon prints the extension on the page glyph.
    expect(
      (await screen.findByRole("link")).querySelector("svg text")?.textContent,
    ).toBe("pdf");
  });

  it("reads access again on a warm revisit and hides titles it no longer may show", async () => {
    // The app's client: data stays fresh for 60s.
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 60_000 } },
    });
    const home = () => (
      <QueryClientProvider client={client}>
        <HomeContinue {...scope} now={now} />
      </QueryClientProvider>
    );
    recordOpen({ kind: "file", id: "f1" }, scope);
    const first = render(home());
    expect(await screen.findByRole("link")).toHaveTextContent("deck.pdf");
    first.unmount();

    // Access is revoked; Core answers only after Home is back on screen.
    const pending = Promise.withResolvers<never>();
    fetchFileResource.mockImplementation(() => pending.promise);
    const second = render(home());

    expect(screen.queryByText("deck.pdf")).toBeNull();
    await act(async () => pending.reject(new Error("403 Forbidden")));
    expect(second.container).toBeEmptyDOMElement();
    expect(fetchFileResource).toHaveBeenCalledTimes(2);
  });

  it("shows the latest open time when the top item is reopened", async () => {
    const nine = new Date(Date.UTC(2026, 11, 6, 9));
    recordOpen({ kind: "file", id: "f1" }, scope, nine);
    renderContinue();
    expect(await screen.findByRole("link")).toHaveTextContent(
      "2026-12-06T09:00:00.000Z",
    );

    const eleven = new Date(Date.UTC(2026, 11, 6, 11));
    act(() => {
      recordOpen({ kind: "file", id: "f1" }, scope, eleven);
    });

    expect(await screen.findByRole("link")).toHaveTextContent(
      "2026-12-06T11:00:00.000Z",
    );
  });

  it("appears as soon as the reader opens something", async () => {
    renderContinue();

    act(() => {
      recordOpen({ kind: "table", id: "t1" }, scope);
    });

    expect(await screen.findByRole("link", { name: /Leads/ })).toHaveAttribute(
      "href",
      "/tables/t1",
    );
  });
});

describe("titleRecentOpens + joinTitles", () => {
  it("fills five from the stored newest after dropping lost ones", async () => {
    const openedAt = now.toISOString();
    const opens = ["gone", "a", "b", "c", "d", "e", "f"].map((id) => ({
      kind: "table" as const,
      id,
      openedAt,
    }));
    getTable.mockImplementation((id: string) =>
      id === "gone" ? notFound() : Promise.resolve({ title: id.toUpperCase() }),
    );

    const titled = joinTitles(opens, await titleRecentOpens(opens, "org-1"));

    expect(titled.map((open) => open.name)).toEqual(["A", "B", "C", "D", "E"]);
  });
});
