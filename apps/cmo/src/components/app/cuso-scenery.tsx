"use client";

import { useSyncExternalStore } from "react";

/** Experiment: the sets Cuso can stand in, picked with `?cuso-env=`. */
export const CUSO_ENVS = ["desk", "wall", "room", "depth"] as const;
export type CusoEnv = (typeof CUSO_ENVS)[number];

/** The set the address names; none means today's bare stage. */
export function cusoEnvFrom(search: string): CusoEnv | null {
  const name = new URLSearchParams(search).get("cuso-env");
  return CUSO_ENVS.find((env) => env === name) ?? null;
}

const subscribe = () => () => {};
const KEY = "cuso-env";

/**
 * The page strips the query as it mounts (`useCmoAppInitialUrl`), so a pick
 * in the address is kept for the tab's session; `?cuso-env=off` clears it.
 */
function pickedEnv(): CusoEnv | null {
  try {
    const asked = new URLSearchParams(window.location.search).get(KEY);
    if (asked !== null) sessionStorage.setItem(KEY, asked);
    return cusoEnvFrom(`?${KEY}=${sessionStorage.getItem(KEY)}`);
  } catch {
    return cusoEnvFrom(window.location.search);
  }
}

/**
 * The set the address names. The server and the first client render read
 * none, so nothing shifts; he lives in the shell, so the pick outlasts page
 * changes.
 */
export function useCusoEnv(): CusoEnv | null {
  return useSyncExternalStore(subscribe, pickedEnv, () => null);
}

/*
 * One flat drawing a set, in his figure's box (0 to 240 square, floor at
 * 222) plus 50 either side: the stage clips what overhangs. Paper fills are
 * `--stage` (light in both themes) and ink is `--primary-foreground`, so his
 * black line always has a light ground. Nothing here is text.
 */
const SETS: Record<CusoEnv, React.ReactNode> = {
  desk: (
    <>
      {/* The screen he works at, left of him. */}
      <rect
        className="ce-paper ce-ink"
        x="-14"
        y="78"
        width="80"
        height="56"
        rx="4"
      />
      <rect
        className="ce-paper ce-ink"
        x="-6"
        y="86"
        width="64"
        height="40"
        rx="2"
      />
      <path className="ce-ink" d="M-15 97h28M-15 107h38M-15 117h20" />
      <circle className="ce-ok" cx="28" cy="95" r="3" />
      <path className="ce-ink" d="M6 136v12M-8 148h28" />
      {/* The lamp and the mug, right of him. */}
      <path className="ce-ink" d="M206 150l8-34 20-12" />
      <path className="ce-warn ce-ink" d="M226 98l16 14-26 6z" />
      <rect
        className="ce-paper ce-ink"
        x="190"
        y="134"
        width="14"
        height="16"
        rx="2"
      />
      {/* The desk. */}
      <rect
        className="ce-paper ce-ink"
        x="-400"
        y="148"
        width="1040"
        height="10"
      />
      <rect
        className="ce-paper ce-ink"
        x="-400"
        y="158"
        width="1040"
        height="64"
      />
      <path className="ce-ink" d="M-400 170h1040" />
    </>
  ),
  wall: (
    <>
      <rect className="ce-wall" x="-400" y="30" width="1040" height="192" />
      <path className="ce-ink" d="M-400 208h1040" />
      {/* The whiteboard. */}
      <rect
        className="ce-paper ce-ink"
        x="168"
        y="46"
        width="86"
        height="64"
        rx="3"
      />
      <path className="ce-ink" d="M178 60h40M178 72h58M178 84h28" />
      <path className="ce-ink" d="M214 98l8-8 8 8 8-12" />
      <path className="ce-ink" d="M174 114h74" />
      {/* Posts pinned up, left of him. */}
      <g transform="rotate(-6 10 60)">
        <rect
          className="ce-warn ce-ink"
          x="-16"
          y="64"
          width="40"
          height="40"
        />
        <path className="ce-ink" d="M-8 56h24M-8 66h16" />
        <circle className="ce-pin" cx="4" cy="44" r="3" />
      </g>
      <g transform="rotate(4 232 162)">
        <rect className="ce-ok ce-ink" x="212" y="134" width="40" height="36" />
        <path className="ce-ink" d="M220 148h24M220 158h12" />
        <circle className="ce-pin" cx="232" cy="138" r="3" />
      </g>
    </>
  ),
  room: (
    <>
      {/* Wall above, floor below, the horizon between. */}
      <rect className="ce-wall" x="-400" y="30" width="1040" height="140" />
      <rect className="ce-paper" x="-400" y="170" width="1040" height="60" />
      <path className="ce-ink" d="M-400 170h1040" />
      {/* The window, and the light it throws on the floor. */}
      <path className="ce-light" d="M-12 128h66l62 76H34z" />
      <rect
        className="ce-paper ce-ink"
        x="-12"
        y="44"
        width="66"
        height="84"
        rx="3"
      />
      <path className="ce-ink" d="M21 44v84M-12 86h66" />
      {/* The plant. */}
      <path className="ce-paper ce-ink" d="M206 188h30l-4 34h-22z" />
      <path
        className="ce-ok ce-ink"
        d="M221 188c-14-6-20-22-14-38 12 4 18 20 14 38z"
      />
      <path
        className="ce-ok ce-ink"
        d="M221 188c4-18 14-30 28-32 2 16-8 28-28 32z"
      />
      <path
        className="ce-ok ce-ink"
        d="M221 188c-2-14 0-28 4-40 8 10 8 26-4 40z"
      />
    </>
  ),
  depth: (
    <>
      <rect className="ce-paper" x="-400" y="196" width="1040" height="26" />
      <g className="ce-far">
        <path
          className="ce-wall"
          d="M-90 222V120l30-24 26 18 34-40 30 30 28-22 36 36 30-26 34 30 38-24 34 24v102z"
        />
      </g>
      <g className="ce-mid">
        <path
          className="ce-paper ce-ink"
          d="M-90 222v-52c24-26 56-26 80 0 24-30 66-30 90 0 28-28 64-24 84 0 24-26 62-24 90 0 20-18 50-18 70 0v52z"
        />
      </g>
      <g className="ce-near">
        <path
          className="ce-ok ce-ink"
          d="M-70 222c2-22 8-34 16-44 2 14 6 28 10 44zM-30 222c4-16 12-26 22-32 0 12 0 22 2 32zM190 222c0-18 4-30 12-40 4 12 6 26 6 40zM226 222c4-24 14-34 26-42 0 18-4 30-8 42zM262 222c2-16 8-26 16-32 2 12 2 22 4 32z"
        />
      </g>
      <path className="ce-ink" d="M-400 222h1040" />
    </>
  ),
};

/** The set behind him; the stage clips it, and it takes no press. */
export function CusoScenery({ env }: { env: CusoEnv }) {
  return (
    <svg
      className="cuso-scenery"
      data-env={env}
      viewBox="-50 0 340 240"
      preserveAspectRatio="xMidYMax meet"
      aria-hidden="true"
      focusable="false"
    >
      {SETS[env]}
    </svg>
  );
}
