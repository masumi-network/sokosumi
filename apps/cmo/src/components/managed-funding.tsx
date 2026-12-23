"use client";

import { useId, useRef, useState } from "react";
import type {
  ManagedGoogleAds,
  ManagedGoogleState,
} from "../lib/managed-google";
import { AdCreditsTotal } from "./ad-credits-total";
import { money } from "./ads";
import { SubmitButton } from "./submit-button";

function usd(cents: number) {
  return money(cents / 100, "USD");
}

/** A monthly budget is whole dollars, so it reads without cents. */
function wholeUsd(cents: number) {
  return cents % 100 === 0 ? usd(cents).replace(/\.00$/, "") : usd(cents);
}

export function ManagedFunding({
  state,
  managedGoogleAds,
}: {
  state: ManagedGoogleState;
  managedGoogleAds: ManagedGoogleAds;
}) {
  const [error, setError] = useState<string | null>(null);
  const request = useRef<{ amountCents: number; requestId: string } | null>(
    null,
  );
  const funds = state.funding;
  const paymentReturn =
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("adPayment");
  if (!funds)
    return (
      <p className="note">
        Choose Check status to see your balance before adding money.
      </p>
    );
  async function addMoney(form: FormData) {
    const amountCents = Math.round(Number(form.get("amount")) * 100);
    if (request.current?.amountCents !== amountCents)
      request.current = { amountCents, requestId: crypto.randomUUID() };
    setError(null);
    const result = await managedGoogleAds({
      action: "checkout",
      ...request.current,
    }).catch(() => null);
    if (result?.state?.checkoutUrl)
      window.location.assign(result.state.checkoutUrl);
    else setError(result?.error ?? "Could not open checkout. Try again.");
  }
  return (
    <section className="paid-panel ad-funding">
      <h3>Marketing balance</h3>
      {paymentReturn === "success" ? (
        <p role="status">
          Only confirmed payments appear here. If your payment is missing, check
          status again before paying a second time.
        </p>
      ) : paymentReturn === "cancelled" ? (
        <p role="status">Checkout cancelled.</p>
      ) : null}
      <p className="num">
        {usd(funds.balanceCents)} left · {usd(funds.availableCents)} available
        for new ads this month
      </p>
      <p className="note">
        {usd(funds.spendCents)} spent · {usd(funds.reservedCents)} reserved for
        campaigns. Updated {new Date(funds.updatedAt).toLocaleString("en")}.
        Google can report spend up to three days late.
      </p>
      {funds.holdReason ? (
        <p role="status">{funds.holdReason}</p>
      ) : state.extrasEnabled !== false ? (
        <form
          aria-label="Add money once"
          action={addMoney}
          className="ads-actions"
        >
          <label className="ads-form-field">
            One-time amount (USD)
            <input
              type="number"
              name="amount"
              inputMode="decimal"
              min="1"
              max="999999.99"
              step="0.01"
              required
            />
          </label>
          <SubmitButton className="button button-primary">
            Add money once
          </SubmitButton>
        </form>
      ) : null}
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
      <p className="note">
        Your unused balance carries forward in this project. Adding money once
        won’t change your monthly budget or start any ads.
      </p>
    </section>
  );
}

const minBudgetCents = 500;

export function AdRenewal({
  renewal,
  pending,
  onChange,
}: {
  renewal: NonNullable<ManagedGoogleState["renewal"]>;
  pending: boolean;
  onChange: (amountCents: number) => Promise<void>;
}) {
  const [amount, choose] = useState(renewal.nextCents);
  const terms = useId();
  const invalid =
    !Number.isInteger(amount / 100) ||
    (amount !== 0 && amount < minBudgetCents) ||
    amount > renewal.maxAdBudgetCents;
  const changed = !invalid && amount !== renewal.nextCents;
  const date = new Date(renewal.renewsAt).toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return (
    <form
      className="paid-panel ad-renewal"
      aria-label="Monthly marketing budget"
      action={() => (changed && !pending ? onChange(amount) : undefined)}
    >
      <h3>Monthly marketing budget</h3>
      <p>
        {renewal.currentCents === 0
          ? "This add-on is optional. "
          : renewal.currentCents !== renewal.nextCents
            ? `Your budget this period is ${wholeUsd(renewal.currentCents)}. `
            : null}
        {renewal.nextCents
          ? `Your next budget is ${wholeUsd(renewal.nextCents)} on ${date}.`
          : `Your next payment on ${date} covers the plan only.`}
      </p>
      <p className="note">
        Choose {wholeUsd(minBudgetCents)} to{" "}
        {wholeUsd(renewal.maxAdBudgetCents)} in whole dollars, or enter{" "}
        {wholeUsd(0)} to turn off refills.{" "}
        {renewal.roundsUpToDollar
          ? "We round each refill up to the nearest dollar. Extra cents carry over without raising your spending limit."
          : "We charge only the amount needed to reach your budget."}
      </p>
      <div className="ads-actions ads-field-row">
        <label className="ads-form-field">
          Budget from {date} (USD)
          <input
            type="number"
            name="renewalBudget"
            inputMode="numeric"
            min={0}
            max={renewal.maxAdBudgetCents / 100}
            step={1}
            value={Number.isFinite(amount) ? amount / 100 : ""}
            required
            aria-invalid={invalid}
            aria-describedby={terms}
            disabled={pending}
            onChange={(event) => choose(event.target.valueAsNumber * 100)}
          />
        </label>
        {renewal.nextCents > 0 ? (
          <button
            className="button button-ghost"
            type="button"
            disabled={pending}
            onClick={() => choose(0)}
          >
            Remove add-on
          </button>
        ) : null}
      </div>
      <div id={terms} className="paid-panel">
        {invalid ? (
          <p className="field-error" role="alert">
            Enter {wholeUsd(0)} or a whole dollar amount from{" "}
            {wholeUsd(minBudgetCents)} to {wholeUsd(renewal.maxAdBudgetCents)}.
          </p>
        ) : changed ? (
          <>
            <AdCreditsTotal
              planLabel="Plan"
              plan={wholeUsd(renewal.planCents)}
              credits={wholeUsd(amount)}
              total={wholeUsd(renewal.planCents + amount)}
            />
            <p className={amount ? "ad-terms" : "note"}>
              {amount
                ? "The new budget starts at renewal. If your balance covers it, you pay for the plan alone."
                : "Removing the add-on keeps your plan and current spending limit in place."}{" "}
              Your unused balance carries forward.
            </p>
          </>
        ) : null}
      </div>
      <fieldset disabled={pending || invalid}>
        {/* Always in the page, so a screen reader hears the text arrive. */}
        <p className="ad-terms ad-unsaved" role="status">
          {changed
            ? "Not saved yet. Choose Save for next renewal to confirm."
            : null}
        </p>
        {amount === renewal.nextCents ? null : (
          <SubmitButton className="button">Save for next renewal</SubmitButton>
        )}
      </fieldset>
    </form>
  );
}
