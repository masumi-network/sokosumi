import { AGENT_NAME } from "../../lib/agent";
import { type CusoArt, type CusoClip, CusoVideo } from "../cuso";

export type Scene =
  | "research"
  | "brand"
  | "planning"
  | "subscribe"
  | "launch"
  | "hero";

const ART: Record<Scene, CusoArt> = {
  research: "researching",
  brand: "pointing",
  planning: "thinking",
  subscribe: "correct",
  launch: "walking",
  hero: "pointing",
};

const CLIP: Record<Scene, CusoClip> = {
  research: "research",
  brand: "point",
  planning: "idea",
  subscribe: "correct",
  launch: "idle",
  hero: "point",
};

const ALT: Record<Scene, string> = {
  research: `${AGENT_NAME} looking through a magnifier`,
  brand: `${AGENT_NAME} pointing`,
  planning: `${AGENT_NAME} thinking`,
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
}

/**
 * A step's lead: Cuso animated on an open stage. While he works, what he is
 * doing sits quietly underneath with a thin progress track.
 */
export function CusoScene({
  scene,
  now = null,
  calling = false,
}: CusoSceneProps) {
  return (
    <div
      className={["ob-scene", now && !calling ? "ob-scene-busy" : ""]
        .filter(Boolean)
        .join(" ")}
    >
      <CusoVideo
        clip={CLIP[scene]}
        fallback={ART[scene]}
        alt={ALT[scene]}
        size={180}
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
