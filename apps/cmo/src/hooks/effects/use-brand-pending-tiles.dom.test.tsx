// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { BrandProfile } from "../../lib/brand-sections";
import {
  pendingTilesStorageKey,
  useBrandPendingTiles,
} from "./use-brand-pending-tiles";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.sessionStorage.clear();
});

const PROJECT_ID = "proj-1";

function Probe({
  profile,
  onReady,
}: {
  profile: BrandProfile;
  onReady: (api: ReturnType<typeof useBrandPendingTiles>) => void;
}) {
  const api = useBrandPendingTiles(PROJECT_ID, profile);
  onReady(api);
  return (
    <div data-active={Object.keys(api.activePendingTiles).sort().join(",")} />
  );
}

it("binds open fixes to exact fix.at and persists retirement to sessionStorage on completion", async () => {
  const latest: { current: ReturnType<typeof useBrandPendingTiles> | null } = {
    current: null,
  };
  const renderProfile = async (profile: BrandProfile) => {
    await act(async () =>
      root.render(
        <Probe
          profile={profile}
          onReady={(api) => {
            latest.current = api;
          }}
        />,
      ),
    );
  };

  await renderProfile({ marketing: { answer: "Social", findings: [] } });
  await act(async () =>
    latest.current?.recordPendingTile("look", "marketing", "Use navy"),
  );

  // Once Core reports the open fix, sessionStorage records its exact fix.at.
  await renderProfile({
    marketing: {
      answer: "Social",
      findings: [],
      fix: { at: "2026-11-30T01:00:00Z", fixed: false, note: "Use navy" },
    },
  });
  expect(latest.current?.activePendingTiles.look?.boundAt).toBe(
    "2026-11-30T01:00:00Z",
  );
  const storedOpen = JSON.parse(
    window.sessionStorage.getItem(pendingTilesStorageKey(PROJECT_ID)) ?? "{}",
  );
  expect(storedOpen.look?.boundAt).toBe("2026-11-30T01:00:00Z");

  // Completing the fix immediately removes the retired entry from sessionStorage.
  await renderProfile({
    marketing: {
      answer: "Social",
      findings: [],
      fix: { at: "2026-11-30T01:00:00Z", fixed: true, note: "Use navy" },
    },
  });
  expect(latest.current?.activePendingTiles).toEqual({});
  expect(
    window.sessionStorage.getItem(pendingTilesStorageKey(PROJECT_ID)),
  ).toBeNull();
});

it("never lets a previously bound entry reclaim a later fix with overlapping or identical text after refresh", async () => {
  const latest: { current: ReturnType<typeof useBrandPendingTiles> | null } = {
    current: null,
  };
  const renderProfile = async (profile: BrandProfile) => {
    await act(async () =>
      root.render(
        <Probe
          profile={profile}
          onReady={(api) => {
            latest.current = api;
          }}
        />,
      ),
    );
  };

  await renderProfile({ marketing: { answer: "Social", findings: [] } });
  await act(async () =>
    latest.current?.recordPendingTile("look", "marketing", "Use navy"),
  );

  // Observe and bind the 01:00:00Z fix, then unmount before completion is seen.
  await renderProfile({
    marketing: {
      answer: "Social",
      findings: [],
      fix: { at: "2026-11-30T01:00:00Z", fixed: false, note: "Use navy" },
    },
  });
  await act(async () => root.unmount());
  root = createRoot(host);

  // Even if another session finishes 01:00:00Z and submits the exact same text
  // at 02:00:00Z, the stale 01:00:00Z binding is retired and cannot reclaim it.
  await renderProfile({
    marketing: {
      answer: "Social",
      findings: [],
      fix: { at: "2026-11-30T02:00:00Z", fixed: false, note: "Use navy" },
    },
  });
  expect(latest.current?.activePendingTiles).toEqual({});
  expect(
    window.sessionStorage.getItem(pendingTilesStorageKey(PROJECT_ID)),
  ).toBeNull();
});
