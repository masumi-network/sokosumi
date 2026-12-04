import type { CusoPose } from "../lib/thread";

/** How Cuso looks on an avatar; same poses as `cusoPose`. */
export type Pose = CusoPose;

/** Cuso's drawings in `public/cuso/`, from the brand guide's 2D poses (`scripts/cuso-poses.py`). */
export type CusoArt =
  | "walking"
  | "friendly"
  | "pointing"
  | "thinking"
  | "correct"
  | "researching";

/** The drawing each status pose shows. */
const POSE_ART: Record<Pose, CusoArt> = {
  reading: "researching",
  thinking: "thinking",
  "needs-you": "pointing",
  reporting: "friendly",
  done: "correct",
};

export function cusoArt(art: CusoArt): string {
  return `/cuso/${art}.svg`;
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

export type CusoClip =
  | "idle"
  | "backflip"
  | "research"
  | "idea"
  | "watch"
  | "point"
  | "correct";

interface CusoVideoProps {
  clip: CusoClip;
  fallback: CusoArt;
  alt?: string;
  size?: number;
  className?: string;
}

/**
 * Animated transparent Cuso video with a static SVG fallback under reduced
 * motion. Zero client effects: native looping video + CSS reduced-motion swap.
 */
export function CusoVideo({
  clip,
  fallback,
  alt = "",
  size = 180,
  className,
}: CusoVideoProps) {
  return (
    <span
      className={["cuso-video-stage", className].filter(Boolean).join(" ")}
      style={{ width: size, height: size }}
      role={alt ? "img" : undefined}
      aria-label={alt || undefined}
    >
      <video
        className="cuso-video"
        autoPlay
        muted
        loop
        playsInline
        aria-hidden="true"
      >
        <source
          src={`/cuso/anim/cuso-${clip}.mov`}
          type='video/mp4; codecs="hvc1"'
        />
        <source src={`/cuso/anim/cuso-${clip}.webm`} type="video/webm" />
      </video>
      <img
        className="cuso-video-fallback"
        src={cusoArt(fallback)}
        alt={alt}
        width={size}
        height={size}
      />
    </span>
  );
}

interface CusoAvatarProps {
  pose: Pose;
  size?: 36 | 48 | 72 | 96 | 176;
}

/** Cuso's pose on his light circle: the status of the screen. */
export function CusoAvatar({ pose, size = 48 }: CusoAvatarProps) {
  return (
    <span className="cuso-avatar" style={{ width: size, height: size }}>
      <img src={cusoArt(POSE_ART[pose])} alt="" width={size} height={size} />
    </span>
  );
}
