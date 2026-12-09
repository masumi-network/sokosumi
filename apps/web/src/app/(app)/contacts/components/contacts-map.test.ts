import type { ContactMapPlace } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import { mapEmptyState } from "@/app/contacts/contacts-view";
import { clusterPlaces } from "./contacts-map";

function place(label: string, x: number, people: number): ContactMapPlace {
  return {
    label,
    latitude: 0,
    longitude: x,
    contacts: Array.from({ length: people }, (_, index) => ({
      id: `${label}-${index}`,
      name: label,
      kind: "PERSON",
      organization: null,
      avatarUrl: null,
    })),
  };
}

describe("clusterPlaces", () => {
  it("puts neighbours on the busiest one's dot and keeps far places apart", () => {
    const clusters = clusterPlaces(
      [place("Milan", 12, 1), place("Zurich", 0, 2), place("Tokyo", 500, 1)],
      20,
      (item) => [item.longitude, item.latitude],
    );
    expect(
      clusters.map((cluster) => ({
        x: cluster.x,
        places: cluster.places.map((item) => item.label),
      })),
    ).toEqual([
      { x: 0, places: ["Zurich", "Milan"] },
      { x: 500, places: ["Tokyo"] },
    ]);
  });
});

describe("mapEmptyState", () => {
  const none = { places: [], unplaced: 0, pending: 0, withoutLocation: 0 };

  it("counts filter matches without a location instead of saying nobody matches", () => {
    expect(mapEmptyState({ ...none, withoutLocation: 1 }, true)).toBe(
      "noLocation",
    );
    expect(mapEmptyState({ ...none, withoutLocation: 3 }, false)).toBe(
      "noLocation",
    );
  });

  it("says nobody matches only when the filter matched nobody", () => {
    expect(mapEmptyState(none, true)).toBe("noMatch");
    expect(mapEmptyState(none, false)).toBe("empty");
    expect(mapEmptyState({ ...none, unplaced: 2 }, true)).toBe("unplaced");
  });

  it("shows the map once anyone is placed or still being placed", () => {
    expect(mapEmptyState({ ...none, pending: 1 }, true)).toBeNull();
    expect(
      mapEmptyState({ ...none, places: [place("Zurich", 0, 1)] }, true),
    ).toBeNull();
  });
});
