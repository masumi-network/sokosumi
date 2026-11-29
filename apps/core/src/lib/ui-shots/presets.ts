/**
 * The camera moves a UI shots job may make, as data. The vendored kit
 * (`kit/`) expects a project script with PAGE, BUILD, REELS and STILLS; Core
 * writes that script from these presets, so no caller's code reaches the
 * stage. The camera moves; the captured page itself is not animated.
 */

export const UI_SHOT_SHAPES = ["16:9", "9:16", "1:1"] as const;
export type UiShotShape = (typeof UI_SHOT_SHAPES)[number];

/** The kit's three move families: a constant pan, an orbit, a close drift. */
export const UI_SHOT_STYLES = ["pan", "arc", "macro"] as const;
export type UiShotStyle = (typeof UI_SHOT_STYLES)[number];

export const UI_SHOTS_FPS = 30;
export const UI_SHOTS_MAX_REEL_SECONDS = 12;
export const UI_SHOTS_MAX_STILLS = 6;
/** The page asked for and this many more of its own site. */
export const UI_SHOTS_MAX_EXTRA_PATHS = 2;

export const UI_SHOTS_FRAME: Record<
  UiShotShape,
  { width: number; height: number }
> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
};

const END_CARD_SECONDS = 3;
/** `Z` in kit/engine.js: pages are drawn at 1.5x, so scene points are too. */
const KIT_ZOOM = 1.5;
/** How far down a page its first shot looks: the top of its first screen. */
const FIRST_SCREEN_HEIGHT = 900;

export interface UiShotsEndCard {
  title: string;
  url: string;
}

export interface UiShotsSpec {
  shape: UiShotShape;
  style: UiShotStyle;
  /** A CSS selector of the element the camera aims at. */
  focus?: string;
  stills: number;
  endCard?: UiShotsEndCard;
}

/** A captured page as the stage lays it out, in CSS pixels of the page. */
export interface StagePage {
  name: string;
  width: number;
  height: number;
  /** The centre of the focus element, when it was found. */
  focus: { x: number; y: number } | null;
}

/** The kit's camera: a target on the page plane, an angle and a distance. */
export interface ShotCamera {
  scene: string;
  tx: number;
  ty: number;
  rx: number;
  rz: number;
  p: number;
  dz: number;
  ox: number;
  oy: number;
  band?: number;
  r1?: number;
  r2?: number;
}

export type PlannedShot =
  | {
      move: "track" | "arc";
      base: ShotCamera;
      from: Partial<ShotCamera>;
      to: Partial<ShotCamera>;
      dur: number;
    }
  | { move: "end"; dur: number };

export interface UiShotsPlan {
  reel: PlannedShot[];
  stills: ShotCamera[];
  seconds: number;
  frames: number;
  frame: { width: number; height: number };
}

/** One angle per style, kept for every shot of the reel. */
const LOOKS: Record<
  UiShotStyle,
  Omit<ShotCamera, "scene" | "tx" | "ty" | "ox">
> = {
  pan: { rx: 53, rz: -58, p: 1550, dz: 600, oy: 40 },
  arc: { rx: 52, rz: -34, p: 1450, dz: 600, oy: 40, band: 200 },
  macro: {
    rx: 40,
    rz: -30,
    p: 1100,
    dz: 950,
    oy: 0,
    band: 150,
    r1: 420,
    r2: 900,
  },
};

/** The longest a shot runs, so a reel cuts before a move goes stale. */
const MAX_SHOT_SECONDS: Record<UiShotStyle, number> = {
  pan: 4.5,
  arc: 5,
  macro: 4,
};

/** How many shots a reel of these pages has: two of a single page. */
function shotCount(pageCount: number): number {
  return pageCount === 1 ? 2 : pageCount;
}

/** Seconds per shot: the longest the style allows that fits the reel. */
function shotSeconds(spec: UiShotsSpec, pageCount: number): number {
  const room =
    UI_SHOTS_MAX_REEL_SECONDS - (spec.endCard ? END_CARD_SECONDS : 0);
  const fits = Math.floor((room / shotCount(pageCount)) * 10) / 10;
  return Math.min(MAX_SHOT_SECONDS[spec.style], fits);
}

/** The reel's length, known before any page is captured: it sets the quote. */
export function uiShotsSeconds(spec: UiShotsSpec, pageCount: number): number {
  const shots = shotSeconds(spec, pageCount) * shotCount(pageCount);
  return round(shots + (spec.endCard ? END_CARD_SECONDS : 0));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Where on a page a shot looks: its focus, else the middle of a screen. */
function target(page: StagePage, screen: number): { tx: number; ty: number } {
  const first = Math.min(page.height, FIRST_SCREEN_HEIGHT) * 0.45;
  const y = page.focus
    ? page.focus.y
    : Math.min(page.height * 0.85, first + screen * FIRST_SCREEN_HEIGHT * 0.7);
  const x = page.focus ? page.focus.x : page.width / 2;
  return { tx: round(x * KIT_ZOOM), ty: round(y * KIT_ZOOM) };
}

function shot(
  spec: UiShotsSpec,
  page: StagePage,
  screen: number,
  dur: number,
  frameWidth: number,
): PlannedShot {
  // The kit's offsets are for a 1920 px wide frame.
  const scale = frameWidth / 1920;
  const base: ShotCamera = {
    scene: page.name,
    ...target(page, screen),
    ...LOOKS[spec.style],
    ox: 0,
  };
  if (spec.style === "arc")
    return { move: "arc", base, from: { rz: -34 }, to: { rz: -62 }, dur };
  const travel = (spec.style === "pan" ? 160 : 60) * scale;
  return {
    move: "track",
    base,
    from: { ox: round(travel) },
    to: { ox: round(-travel) },
    dur,
  };
}

/** The camera of a shot part way through its move, for a still. */
function cameraAt(planned: PlannedShot, progress: number): ShotCamera | null {
  if (planned.move === "end") return null;
  const camera = { ...planned.base };
  for (const key of Object.keys(planned.to) as (keyof ShotCamera)[]) {
    const from = planned.from[key];
    const to = planned.to[key];
    if (typeof from === "number" && typeof to === "number")
      Object.assign(camera, { [key]: round(from + (to - from) * progress) });
  }
  return camera;
}

/**
 * The reel and stills for these pages: one shot per page (two of a single
 * page, the second further down), hard cuts, one angle throughout, then the
 * end card. Stills are taken part way through the shots, in turn.
 */
export function planUiShots(
  spec: UiShotsSpec,
  pages: readonly StagePage[],
): UiShotsPlan {
  if (pages.length === 0) throw new Error("UI shots need a page");
  const frame = UI_SHOTS_FRAME[spec.shape];
  const dur = shotSeconds(spec, pages.length);
  const views =
    pages.length === 1
      ? [
          { page: pages[0]!, screen: 0 },
          { page: pages[0]!, screen: 1 },
        ]
      : pages.map((page) => ({ page, screen: 0 }));
  const reel: PlannedShot[] = views.map((view) =>
    shot(spec, view.page, view.screen, dur, frame.width),
  );
  if (spec.endCard) reel.push({ move: "end", dur: END_CARD_SECONDS });
  const moving = reel.filter((planned) => planned.move !== "end");
  const rounds = Math.ceil(spec.stills / moving.length);
  const stills = Array.from({ length: spec.stills }, (_, index) => {
    const progress = (Math.floor(index / moving.length) + 0.5) / rounds;
    return cameraAt(moving[index % moving.length]!, progress)!;
  });
  const seconds = uiShotsSeconds(spec, pages.length);
  return {
    reel,
    stills,
    seconds,
    frames: Math.round(seconds * UI_SHOTS_FPS),
    frame,
  };
}

/** The time of every frame, in seconds from the start of the reel. */
export function frameTimes(plan: UiShotsPlan): number[] {
  return Array.from(
    { length: plan.frames },
    (_, index) => index / UI_SHOTS_FPS,
  );
}

/** JSON that is safe inside a `<script>`: no `</script>`, no HTML comment. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/**
 * The kit's project script for this plan. Everything in it is data from
 * `planUiShots` and the end card's words, embedded as JSON; the functions
 * are the kit's own (`track`, `arc`, `setAll`).
 */
export function projectScript(
  plan: UiShotsPlan,
  pages: readonly StagePage[],
  endCard: UiShotsEndCard | undefined,
): string {
  const page = Object.fromEntries(
    pages.map((entry) => [entry.name, [entry.width, entry.height]]),
  );
  return `const PAGE = ${scriptJson(page)};
function cleanChrome() {}
const BUILD = {};
const END_CARD = ${scriptJson(endCard ?? { title: "", url: "" })};
function afterBuild() {
  setAll("end-title", (el) => (el.textContent = END_CARD.title));
  setAll("end-url", (el) => (el.textContent = END_CARD.url));
  setAll("end-logo", (el) => (el.textContent = ""));
}
const PLAN = ${scriptJson({ reel: plan.reel, stills: plan.stills })};
const still = () => {};
const REELS = {
  main: PLAN.reel.map((shot) =>
    shot.move === "end"
      ? { xfade: 0, dur: shot.dur, end: true }
      : {
          xfade: 0,
          ...(shot.move === "arc" ? arc : track)(shot.base, shot.from, shot.to, shot.dur),
          state: still,
        },
  ),
};
const STILLS = PLAN.stills.map((cam) => ({ cam, state: still }));
`;
}
