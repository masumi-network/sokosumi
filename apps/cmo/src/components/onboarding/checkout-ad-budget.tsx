"use client";

import { useId } from "react";
import { AdCreditsTotal } from "../ad-credits-total";
import { money } from "../strategy-core";

interface CheckoutAdBudgetProps {
  /** The typed budget in cents: 0 is none, NaN is unreadable. */
  adBudget: number;
  /** The budget that will be charged, in cents: 0 when none or invalid. */
  selected: number;
  /** The most the chosen plan takes, in cents. */
  maximum: number;
  invalid: boolean;
  /** The chosen plan's name and monthly price, as its card shows them. */
  planName: string;
  planPrice: string;
  /** The plan and the ad credits together, in cents. */
  total: number;
  /** The limit set on the Ad spending step, offered as the budget. */
  adLimit?: number | undefined;
  /** A free first month is on offer; an ad budget replaces it. */
  freeMonthOffer: boolean;
  disabled: boolean;
  onChange: (cents: number) => void;
}

/**
 * Subscribe's optional monthly Google Ads budget: the amount, what it adds
 * up to with the plan every month, and the way back to the plan alone.
 */
export function CheckoutAdBudget({
  adBudget,
  selected,
  maximum,
  invalid,
  planName,
  planPrice,
  total,
  adLimit,
  freeMonthOffer,
  disabled,
  onChange,
}: CheckoutAdBudgetProps) {
  const terms = useId();
  const most = money(maximum / 100, "USD");
  return (
    <div className="ads-panel ob-ad-budget">
      <div className="ads-actions ads-field-row">
        <label className="ads-form-field">
          Monthly Google Ads budget (USD)
          <input
            type="number"
            name="monthlyAdBudget"
            min={0}
            max={maximum / 100}
            step={1}
            inputMode="numeric"
            placeholder="0"
            value={
              Number.isFinite(adBudget) && adBudget !== 0 ? adBudget / 100 : ""
            }
            aria-invalid={invalid}
            aria-describedby={terms}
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
            Use {money(adLimit / 100, "USD")} limit
          </button>
        ) : null}
        <button
          className="button button-ghost"
          type="button"
          disabled={disabled}
          onClick={() => onChange(0)}
        >
          Skip ad budget
        </button>
      </div>
      <div id={terms} className="ads-panel">
        {invalid ? (
          <p className="field-error" role="alert">
            Enter a whole dollar amount from $0 to {most}, or choose Skip ad
            budget for the plan alone.
          </p>
        ) : selected ? (
          <>
            <AdCreditsTotal
              planLabel={`${planName} plan`}
              plan={planPrice}
              credits={money(selected / 100, "USD")}
              total={money(total / 100, "USD")}
            />
            <p className="ad-terms">
              You pay the full amount every month, even while ads are paused or
              awaiting approval.
            </p>
            {freeMonthOffer ? (
              <p className="ad-terms">
                Your free first month no longer applies. Choose Skip ad budget
                to keep it.
              </p>
            ) : null}
            <p className="note">
              Unused credits carry forward. This sets your Google Ads limit.
            </p>
          </>
        ) : (
          <p className="note">
            Optional. Enter $1 to {most} in whole dollars to buy Google Ads
            credits with your plan every month, or leave blank for the plan
            alone. An owner or admin approves each launch.
            {freeMonthOffer
              ? " An ad budget replaces your free first month."
              : ""}
          </p>
        )}
      </div>
    </div>
  );
}
