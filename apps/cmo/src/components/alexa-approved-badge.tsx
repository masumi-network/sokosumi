import { Check } from "lucide-react";

/**
 * Human quality approval badge shown once Alexa has reviewed and approved the
 * post, saying so when she changed its words first. The piece sheet spells it
 * out; a Calendar card (`compact`) shows only her face over its corner and
 * says the words on hover.
 */
export function AlexaApprovedBadge({
  reviewerName = "Alexa",
  edited = false,
  compact = false,
}: {
  reviewerName?: string;
  edited?: boolean;
  compact?: boolean;
}) {
  const fullLabel = `${reviewerName}-Approved · ${edited ? "Edited" : "Reviewed"} by our human CMO`;
  const face = (
    <span className="alexa-badge-face" aria-hidden="true">
      <img src="/images/alexa.jpg" alt="" loading="lazy" />
      <span className="alexa-badge-check">
        <Check strokeWidth={3} />
      </span>
    </span>
  );
  if (compact) {
    return (
      <span className="alexa-stamp" role="img" aria-label={fullLabel}>
        {face}
        <span className="alexa-stamp-tip" aria-hidden="true">
          {fullLabel}
        </span>
      </span>
    );
  }
  return (
    <span className="alexa-badge" title={fullLabel}>
      {face}
      <span>{fullLabel}</span>
    </span>
  );
}
