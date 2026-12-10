import type { CusoPose } from "../lib/thread";

/** How Cuso looks on an avatar; same poses as `cusoPose`. */
export type Pose = CusoPose;

/** Cuso's landing-page drawings in `public/cuso/` (light + `-dark.svg` white-halo pairs). */
export type CusoArt =
  | "walking"
  | "friendly"
  | "pointing"
  | "thinking"
  | "researching"
  | "watching"
  | "idea"
  | "writing"
  | "creating"
  | "correct"
  | "confused";

/** All animated transparent Cuso clips in `public/cuso/anim/`. */
export type CusoClip =
  | "idle"
  | "walk"
  | "backflip"
  | "research"
  | "idea"
  | "watch"
  | "point"
  | "think"
  | "write"
  | "create"
  | "correct"
  | "confused";

/** The drawing each status pose shows. */
const POSE_ART: Record<Pose, CusoArt> = {
  reading: "researching",
  thinking: "thinking",
  "needs-you": "pointing",
  reporting: "friendly",
  done: "correct",
};

/** Default still fallback matched to each transparent video clip. */
export const CLIP_ART: Record<CusoClip, CusoArt> = {
  idle: "friendly",
  walk: "walking",
  backflip: "correct",
  research: "researching",
  idea: "idea",
  watch: "watching",
  point: "pointing",
  think: "thinking",
  write: "writing",
  create: "creating",
  correct: "correct",
  confused: "confused",
};

/** Default transparent clip matched to each Cuso drawing. */
export const ART_CLIP: Record<CusoArt, CusoClip> = {
  walking: "walk",
  friendly: "idle",
  pointing: "point",
  thinking: "think",
  researching: "research",
  watching: "watch",
  idea: "idea",
  writing: "write",
  creating: "create",
  correct: "correct",
  confused: "confused",
};

export function cusoArt(
  art: CusoArt,
  scheme: "light" | "dark" = "light",
): string {
  return scheme === "dark" ? `/cuso/${art}-dark.svg` : `/cuso/${art}.svg`;
}

interface CusoPictureProps {
  art: CusoArt;
  alt?: string;
  size?: number;
  className?: string;
}

/**
 * Light/dark theme-aware static Cuso vector. Renders the dark-surface
 * white-outlined variant whenever dark mode is active (root data-theme,
 * system preference, or `.ds-board.dark` / `.ds-screen.dark`).
 */
export function CusoPicture({
  art,
  alt = "",
  size,
  className,
}: CusoPictureProps) {
  return (
    <span className={["cuso-picture", className].filter(Boolean).join(" ")}>
      <img
        className="cuso-art-light"
        src={cusoArt(art, "light")}
        alt={alt}
        width={size}
        height={size}
      />
      <img
        className="cuso-art-dark"
        src={cusoArt(art, "dark")}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
      />
    </span>
  );
}

/** Cuso's profile picture, his face on Iris (the brand guide's `cmo-xyz-pfp-face-iris`), always round. */
export function CusoFace({ size }: { size: 26 | 36 | 48 }) {
  return (
    <img
      className="cuso-face"
      src="/cuso/face-128.webp"
      srcSet="/cuso/face-64.webp 64w, /cuso/face-128.webp 128w, /cuso/face-256.webp 256w"
      sizes={`${size}px`}
      alt=""
      width={size}
      height={size}
    />
  );
}

interface CusoAvatarProps {
  pose: Pose;
  size?: 36 | 48 | 72 | 96 | 176;
}

/** Cuso's pose in an avatar circle, adapting ink outline to light or dark surfaces. */
export function CusoAvatar({ pose, size = 48 }: CusoAvatarProps) {
  return (
    <span className="cuso-avatar" style={{ width: size, height: size }}>
      <CusoPicture art={POSE_ART[pose]} size={size} />
    </span>
  );
}
