import { AGENT_NAME } from "../../lib/agent";
import { type CusoArt, type CusoClip } from "../cuso";
import { CusoVideo } from "../cuso-video";

/** Cuso is the same size on every hiring screen. */
export const ONBOARDING_CUSO_SIZE = 200;

export type Scene =
  | "research"
  | "brand"
  | "writing"
  | "planning"
  | "subscribe"
  | "launch"
  | "hero";

const ART: Record<Scene, CusoArt> = {
  research: "researching",
  brand: "pointing",
  writing: "writing",
  planning: "idea",
  subscribe: "correct",
  launch: "walking",
  hero: "pointing",
};

const CLIP: Record<Scene, CusoClip> = {
  research: "research",
  brand: "point",
  writing: "write",
  planning: "idea",
  subscribe: "correct",
  launch: "walk",
  hero: "point",
};

const ALT: Record<Scene, string> = {
  research: `${AGENT_NAME} looking through a magnifier`,
  brand: `${AGENT_NAME} pointing`,
  writing: `${AGENT_NAME} writing`,
  planning: `${AGENT_NAME} planning`,
  subscribe: `${AGENT_NAME} holding up a check mark`,
  launch: `${AGENT_NAME} walking`,
  hero: `${AGENT_NAME} pointing at you`,
};

interface CusoSceneProps {
  scene: Scene;
  /** What he is doing right now; set while he works, so the wait shows. */
  now?: string | null;
  /** The label on Iris: he needs the owner. */
  calling?: boolean;
  /** Override the clip/fallback for dynamic scene states. */
  clip?: CusoClip;
  fallback?: CusoArt;
}

/**
 * A step's lead: Cuso animated on an open stage. While he works, what he is
 * doing sits quietly underneath with a thin progress track.
 */
export function CusoScene({
  scene,
  now = null,
  calling = false,
  clip,
  fallback,
}: CusoSceneProps) {
  return (
    <div
      className={["ob-scene", now && !calling ? "ob-scene-busy" : ""]
        .filter(Boolean)
        .join(" ")}
    >
      <CusoVideo
        clip={clip ?? CLIP[scene]}
        fallback={fallback ?? ART[scene]}
        alt={ALT[scene]}
        size={ONBOARDING_CUSO_SIZE}
        className="ob-scene-art"
      />
      {now ? (
        // A new label settles in when the activity updates.
        <span
          key={now}
          className={calling ? "ob-scene-now ob-scene-call" : "ob-scene-now"}
          aria-hidden="true"
        >
          {calling ? null : <span className="ob-box-dot" />}
          <span className="ob-scene-text">{now}</span>
        </span>
      ) : null}
      {now && !calling ? (
        <span className="ob-scene-bar" aria-hidden="true" />
      ) : null}
    </div>
  );
}
