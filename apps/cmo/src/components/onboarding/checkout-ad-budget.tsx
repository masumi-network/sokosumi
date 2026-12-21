"use client";

import { useId, useState } from "react";
import { money } from "../strategy-core";

interface CheckoutAdBudgetProps {
  /** The typed budget in cents: 0 is none, NaN is unreadable. */
  adBudget: number;
  /** The budget that will be charged, in cents: 0 when none or invalid. */
  selected: number;
  /** The most the chosen plan takes, in cents. */
  maximum: number;
  invalid: boolean;
  /** The monthly ad budget of the strategy, in cents, offered as the budget. */
  adLimit?: number | undefined;
  /** A free first month is on offer; a marketing budget replaces it. */
  freeMonthOffer: boolean;
  disabled: boolean;
  onChange: (cents: number) => void;
}

/**
 * Subscribe's optional monthly marketing budget, as an add-on under the
 * plans: left out until its box is ticked, then the amount and what it adds
 * up to with the plan in a separate order summary. Unticking it is the way back to the plan
 * alone.
 */
export function CheckoutAdBudget({
  adBudget,
  selected,
  maximum,
  invalid,
  adLimit,
  freeMonthOffer,
  disabled,
  onChange,
}: CheckoutAdBudgetProps) {
  const id = useId();
  const [added, setAdded] = useState(adBudget !== 0);
  const most = money(maximum / 100, "USD");
  return (
    <div className="ob-ad-budget">
      <label className="ob-ad-budget-pick">
        <input
          type="checkbox"
          name="marketingBudget"
          checked={added}
          aria-labelledby={`${id}-name ${id}-optional`}
          aria-describedby={`${id}-about`}
          disabled={disabled}
          onChange={(event) => {
            setAdded(event.target.checked);
            // Removing it drops the amount, so nothing typed is charged.
            if (!event.target.checked) onChange(0);
          }}
        />
        <span id={`${id}-name`} className="ob-ad-budget-name">
          Marketing budget
        </span>
        <span id={`${id}-optional`} className="tag">
          Optional
        </span>
        <span id={`${id}-about`} className="ob-ad-budget-about">
          Set a monthly budget for Google Ads managed by Cuso.
          {added ? "" : " You can subscribe without it."}
          {freeMonthOffer && !selected
            ? " Adding a budget replaces your free first month."
            : ""}
        </span>
      </label>
      {added ? (
        <div className="paid-panel ob-ad-budget-amount">
          <div className="ads-actions ads-field-row">
            <label className="ads-form-field">
              Monthly amount (USD)
              <input
                type="number"
                name="monthlyAdBudget"
                min={0}
                max={maximum / 100}
                step={1}
                inputMode="numeric"
                placeholder="0"
                value={
                  Number.isFinite(adBudget) && adBudget !== 0
                    ? adBudget / 100
                    : ""
                }
                aria-invalid={invalid}
                aria-describedby={`${id}-terms`}
                disabled={disabled}
                onChange={(event) =>
                  onChange(
                    event.target.validity.badInput
                      ? Number.NaN
                      : Number(event.target.value) * 100,
                  )
                }
              />
            </label>
            {adLimit &&
            adLimit <= maximum &&
            adLimit % 100 === 0 &&
            adBudget !== adLimit ? (
              <button
                className="button button-ghost"
                type="button"
                disabled={disabled}
                onClick={() => onChange(adLimit)}
              >
                Use {money(adLimit / 100, "USD")} from your strategy
              </button>
            ) : null}
          </div>
          <div id={`${id}-terms`} className="paid-panel">
            {invalid ? (
              <p className="field-error" role="alert">
                Enter a whole dollar amount from $1 to {most}, or remove the
                marketing budget to pay for the plan alone.
              </p>
            ) : selected ? (
              <>
                <p className="ad-terms">
                  Unused money rolls over. Each month, you only pay to refill
                  your budget to {money(selected / 100, "USD")}.
                </p>
                {freeMonthOffer ? (
                  <p className="ad-terms">
                    Your free first month no longer applies. Remove the
                    marketing budget to keep it.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="note">
                Enter $1 to {most} in whole dollars or leave blank for the plan
                alone. An owner or admin approves each launch.
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
