// @vitest-environment happy-dom

import type { CmoCompetitors } from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { competitors } from "../app/design-system/app/competitors-fixture";
import { brain, draft } from "../test-fixtures/onboarding";
import { CompetitorWatch, type WatchActions } from "./competitor-watch";
import { BrandStep } from "./onboarding/brand-step";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const text = () => container.textContent ?? "";
const buttons = (label: string) =>
  [...container.querySelectorAll("button")].filter(
    (element) => element.textContent === label,
  );
const press = (label: string, index = 0) =>
  act(async () => {
    const found = buttons(label)[index];
    if (!found) throw new Error(`No button "${label}"`);
    found.click();
  });
const type = (input: HTMLInputElement | null, value: string) =>
  act(async () => {
    if (!input) throw new Error("No field");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

const added: CmoCompetitors = {
  ...competitors,
  competitors: [
    ...competitors.competitors,
    {
      ...(competitors.competitors[0] as CmoCompetitors["competitors"][number]),
      id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000009",
      name: "Zcal",
      websiteUrl: "https://zcal.example/",
      source: "MEMBER",
    },
  ],
};

function actions(patch: Partial<WatchActions> = {}): WatchActions {
  const same = async () => ({ competitors, error: null });
  return {
    loadCompetitors: async () => competitors,
    addCompetitor: same,
    updateCompetitor: same,
    removeCompetitor: same,
    ...patch,
  };
}

describe("CompetitorWatch", () => {
  it("adds a competitor by name and website and shows it as the owner's", async () => {
    const addCompetitor = vi.fn(async () => ({
      competitors: added,
      error: null,
    }));
    await act(async () =>
      root.render(<CompetitorWatch actions={actions({ addCompetitor })} />),
    );
    expect(text()).toContain("Northwind");
    expect(text()).not.toContain("You added");

    await press("Add a competitor");
    const fields =
      container.querySelectorAll<HTMLInputElement>(".comp-form input");
    await type(fields[0] ?? null, "Zcal");
    await type(fields[1] ?? null, "https://zcal.example/");
    await press("Add competitor");

    expect(addCompetitor).toHaveBeenCalledWith({
      name: "Zcal",
      websiteUrl: "https://zcal.example/",
      pricingUrl: null,
      instagramHandle: null,
      facebookHandle: null,
    });
    expect(text()).toContain("Zcal");
    expect(text()).toContain("You added");
    expect(container.querySelector(".comp-form")).toBeNull();
  });

  it("shows Core's refusal beside the form and keeps it open", async () => {
    await act(async () =>
      root.render(
        <CompetitorWatch
          actions={actions({
            addCompetitor: async () => ({
              competitors: null,
              error: "You already watch Northwind.",
            }),
          })}
        />,
      ),
    );
    await press("Add a competitor");
    await type(
      container.querySelector<HTMLInputElement>(".comp-form input[required]"),
      "Northwind",
    );
    await press("Add competitor");
    expect(
      container.querySelector(".comp-form [role='alert']")?.textContent,
    ).toBe("You already watch Northwind.");
  });

  it("drops a remove's refusal once the owner does something else", async () => {
    await act(async () =>
      root.render(
        <CompetitorWatch
          actions={actions({
            removeCompetitor: async () => ({
              competitors: null,
              error: "That didn't go through. Try again.",
            }),
          })}
        />,
      ),
    );
    await press("Remove");
    expect(container.querySelector("[role='alert']")).not.toBeNull();
    await press("Add a competitor");
    expect(container.querySelector("[role='alert']")).toBeNull();
  });

  it("swaps the add button for the limit note once the list is full", async () => {
    const full = { ...competitors, limit: competitors.competitors.length };
    await act(async () =>
      root.render(
        <CompetitorWatch
          actions={actions({ loadCompetitors: async () => full })}
        />,
      ),
    );
    expect(buttons("Add a competitor")).toHaveLength(0);
    expect(text()).toContain(
      `That is all ${full.limit}. Remove one to watch another.`,
    );
  });

  it("invites the owner to add one when nobody is watched", async () => {
    await act(async () =>
      root.render(
        <CompetitorWatch
          actions={actions({
            loadCompetitors: async () => ({ ...competitors, competitors: [] }),
          })}
        />,
      ),
    );
    expect(text()).toContain("Nobody yet. Add one you know.");
    expect(buttons("Add a competitor")).toHaveLength(1);
  });

  it("offers to load again when the list does not load", async () => {
    const loadCompetitors = vi
      .fn<WatchActions["loadCompetitors"]>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(competitors);
    await act(async () =>
      root.render(<CompetitorWatch actions={actions({ loadCompetitors })} />),
    );
    expect(text()).toContain("Your competitors did not load.");
    await press("Try again");
    expect(text()).toContain("Northwind");
  });
});

describe("BrandStep competitors", () => {
  const renderStep = (
    overview: ReturnType<typeof draft>,
    given: WatchActions = actions(),
  ) =>
    act(async () =>
      root.render(
        <BrandStep
          overview={overview}
          messages={[]}
          onCorrect={async () => {}}
          onSave={async () => {}}
          competitors={given}
        />,
      ),
    );
  const openTile = async () => {
    const tile = [...container.querySelectorAll("button")].find((element) =>
      element.textContent?.includes("Competitors"),
    );
    if (!tile) throw new Error("No Competitors tile");
    await act(async () => tile.click());
  };

  it("lets the owner add a competitor from the Competitors tile", async () => {
    const addCompetitor = vi.fn(async () => ({
      competitors: added,
      error: null,
    }));
    await renderStep(draft(), actions({ addCompetitor }));
    await openTile();
    expect(text()).toContain("Northwind");

    await press("Add a competitor");
    await type(
      container.querySelector<HTMLInputElement>(".comp-form input[required]"),
      "Zcal",
    );
    await press("Add competitor");
    expect(addCompetitor).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Zcal" }),
    );
    expect(text()).toContain("You added");
  });

  it("keeps Cuso's notes on each competitor beside the watch list", async () => {
    await renderStep(
      draft({
        brandBrain: {
          ...brain,
          competitors: [
            { name: "Moonshot", url: "https://moonshot.io", note: "Cheaper" },
          ],
        },
      }),
    );
    await openTile();
    expect(text()).toContain("Moonshot · Cheaper");
    expect(text()).toContain("Who I watch");
  });

  it("shows the Competitors tile when research found none, in words an add keeps true", async () => {
    await renderStep(draft({ brandBrain: { ...brain, competitors: [] } }));
    const tile = container.querySelector(".ob-tiles")?.textContent ?? "";
    expect(tile).toContain("Competitors");
    expect(tile).toContain("Add the ones you know.");
    expect(tile).not.toContain("None found");
  });

  it("shows a retry notice when loading competitors returns null or rejects, and reloads on Try again", async () => {
    const loadCompetitors = vi
      .fn<() => Promise<CmoCompetitors | null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(competitors);

    await act(async () =>
      root.render(<CompetitorWatch actions={actions({ loadCompetitors })} />),
    );
    expect(text()).toContain("Your competitors did not load.");

    await press("Try again");
    expect(text()).toContain("Your competitors did not load.");

    await press("Try again");
    expect(text()).toContain("Northwind");
    expect(loadCompetitors).toHaveBeenCalledTimes(3);
  });
});
