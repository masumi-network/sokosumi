import { AssistantOrb } from "@/components/aurora-orb";
import { cn } from "@/lib/utils";

/** One seed, so the SEO agent has the same face in every Audit. */
export const SEO_AGENT_SEED = "sokosumi-seo-agent";
/** The orb draws at this size; its class sets the size on screen. */
export const ORB_DRAW_PX = 64;

/**
 * The agent's face, still, as the mark on a control that opens the chat. It lives apart from the chat turn, so a
 * button on any tab does not load the chat with it.
 */
export function SeoAgentMark({ className }: { className?: string }) {
  return (
    <AssistantOrb
      seed={SEO_AGENT_SEED}
      size={ORB_DRAW_PX}
      animate={false}
      expression="idle"
      className={cn(
        "ring-border size-5 shrink-0 rounded-full ring-1",
        className,
      )}
    />
  );
}
