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
        Choose Check status to load your ad credits before buying more.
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
    <section className="ads-panel ad-funding">
      <h3>Google Ads credits</h3>
      {paymentReturn === "success" ? (
        <p role="status">
          Only confirmed payments appear here. If your payment is missing, check
          status again before paying a second time.
        </p>
      ) : paymentReturn === "cancelled" ? (
        <p role="status">Checkout cancelled.</p>
      ) : null}
      <p className="num">
        {usd(funds.balanceCents)} left for Google ads ·{" "}
        {usd(funds.availableCents)} available for new ads this month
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
          aria-label="Buy extra ad credits"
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
            Buy extra ad credits
          </SubmitButton>
        </form>
      ) : null}
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
      <p className="note">
        Unused ad credits carry forward for this project. Extra purchases are
        charged once and don’t change your renewal or start ads.
      </p>
    </section>
  );
}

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
    amount < 0 ||
    amount > renewal.maxAdBudgetCents;
  const changed = !invalid && amount !== renewal.nextCents;
  const date = new Date(renewal.renewsAt).toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return (
    <form
      className="ads-panel ad-renewal"
      aria-label="Monthly ad credits"
      action={() => onChange(amount)}
    >
      <h3>Monthly ad credits</h3>
      <p>
        {wholeUsd(renewal.currentCents)} in ad credits this period.{" "}
        {renewal.nextCents
          ? `Your next payment on ${date} includes ${wholeUsd(renewal.nextCents)} for ads.`
          : `Your next payment on ${date} includes no ad credits.`}
      </p>
      <div className="ads-actions ads-field-row">
        <label className="ads-form-field">
          Ad budget from {date} (USD)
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
            Stop monthly purchases
          </button>
        ) : null}
      </div>
      <div id={terms} className="ads-panel">
        {invalid ? (
          <p className="field-error" role="alert">
            Enter a whole dollar amount from $0 to{" "}
            {wholeUsd(renewal.maxAdBudgetCents)}.
          </p>
        ) : (
          <>
            <AdCreditsTotal
              planLabel="Plan"
              plan={wholeUsd(renewal.planCents)}
              credits={wholeUsd(amount)}
              total={wholeUsd(renewal.planCents + amount)}
            />
            <p className={amount ? "ad-terms" : "note"}>
              {amount
                ? `${changed ? "The new limit starts at renewal. " : ""}You pay the full amount even if ads are paused.`
                : "Stopping purchases leaves your current spending limit in place."}{" "}
              Unused credits carry forward.
            </p>
          </>
        )}
      </div>
      <fieldset disabled={pending || invalid || amount === renewal.nextCents}>
        {/* Always in the page, so a screen reader hears the text arrive. */}
        <p className="ad-terms ad-unsaved" role="status">
          {changed
            ? "Not saved yet. Choose Save for next renewal to confirm."
            : null}
        </p>
        <SubmitButton className="button">Save for next renewal</SubmitButton>
      </fieldset>
    </form>
  );
}
