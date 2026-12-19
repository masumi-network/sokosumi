import "./ad-credits.css";

/**
 * What a monthly ad budget adds up to: the plan, the marketing budget, and the
 * initial payment or maximum renewal after balance carryover. The amounts arrive formatted.
 */
export function AdCreditsTotal({
  planLabel,
  plan,
  credits,
  total,
  initial = false,
}: {
  /** The chosen plan's name and monthly price, as its card shows them. */
  planLabel: string;
  plan: string;
  credits: string;
  /** The plan and the marketing budget together, formatted from cents. */
  total: string;
  initial?: boolean;
}) {
  return (
    <dl className="ad-total" aria-label="Order summary">
      <div>
        <dt>{planLabel}</dt>
        <dd>{plan}</dd>
      </div>
      <div>
        <dt>Marketing budget</dt>
        <dd>{credits}</dd>
      </div>
      <div>
        <dt>{initial ? "Due today" : "Maximum at renewal"}</dt>
        <dd>{total} before tax</dd>
      </div>
    </dl>
  );
}
