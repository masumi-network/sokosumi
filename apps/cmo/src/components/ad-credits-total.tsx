import "./ad-credits.css";

/**
 * What a monthly ad budget adds up to: the plan, the marketing budget, and the
 * amount charged every month. The amounts arrive formatted.
 */
export function AdCreditsTotal({
  planLabel,
  plan,
  credits,
  total,
}: {
  planLabel: string;
  plan: string;
  credits: string;
  total: string;
}) {
  return (
    <dl className="ad-total">
      <div>
        <dt>{planLabel}</dt>
        <dd>{plan}</dd>
      </div>
      <div>
        <dt>Marketing budget</dt>
        <dd>{credits}</dd>
      </div>
      <div>
        <dt>Total</dt>
        <dd>{total} every month before tax</dd>
      </div>
    </dl>
  );
}
