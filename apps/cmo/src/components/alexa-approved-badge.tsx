import { Check } from "lucide-react";

/**
 * Human quality approval badge shown on Calendar cards and the piece sheet
 * once Alexa has reviewed and approved the post.
 */
export function AlexaApprovedBadge({
  reviewerName = "Alexa",
  compact = false,
}: {
  reviewerName?: string;
  compact?: boolean;
}) {
  const fullLabel = `${reviewerName}-Approved · Reviewed by our CMO`;
  return (
    <span
      className={compact ? "alexa-badge alexa-badge-compact" : "alexa-badge"}
      title={fullLabel}
      aria-label={fullLabel}
    >
      <span className="alexa-badge-face" aria-hidden="true">
        <img
          src="/images/alexa.jpg"
          alt=""
          width={18}
          height={18}
          loading="lazy"
        />
        <span className="alexa-badge-check">
          <Check size={8} strokeWidth={3} />
        </span>
      </span>
      <span>{compact ? `${reviewerName}-Approved` : fullLabel}</span>
    </span>
  );
}
