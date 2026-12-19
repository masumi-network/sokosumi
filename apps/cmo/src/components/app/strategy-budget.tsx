"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { useState } from "react";
import { AGENT_NAME } from "../../lib/agent";
import { strategyApproved } from "../../lib/strategy";
import type { View } from "../../lib/views";
import { money } from "../ads";
import { SubmitButton } from "../submit-button";
import type { CmoAppActions } from "./cmo-app";
import { ViewLink } from "./view-link";

/** Where a requested budget stands: being written, or waiting for approval. */
export function StrategyBudgetStatus({ overview }: { overview: CmoOverview }) {
  const latest = overview.strategy?.ads;
  return overview.work?.kind === "strategy" &&
    overview.work.status === "running" ? (
    <p role="status">{AGENT_NAME} is updating your strategy.</p>
  ) : latest && !strategyApproved(overview) ? (
    <p>Awaiting approval · {money(latest.monthly, latest.currency)} a month</p>
  ) : null;
}

/** The strategy's monthly ad budget, and the form that asks for another. */
export function StrategyBudget({
  overview,
  setAdBudget,
  onChange,
  openView,
}: {
  overview: CmoOverview;
  setAdBudget: CmoAppActions["setAdBudget"];
  onChange: (next: CmoOverview) => void;
  openView: (view: View) => void;
}) {
  const approved = overview.approvedStrategy?.ads;
  const latest = overview.strategy?.ads;
  const currency = latest?.currency ?? approved?.currency;
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const [amount, setAmount] = useState<string | null>(null);
  const [billingCode, setBillingCode] = useState("");
  const [useUsd, setUseUsd] = useState(false);
  const requestedCurrency = useUsd ? "USD" : currency;

  async function request(form: FormData) {
    const monthly = Number(form.get("monthly"));
    const code =
      requestedCurrency ?? String(form.get("currency")).toUpperCase();
    setError(null);
    setRequested(false);
    if (
      monthly === latest?.monthly &&
      latest.setByOwner &&
      code === latest.currency
    ) {
      setError("Enter a different monthly amount.");
      return;
    }
    try {
      const result = await setAdBudget(monthly, code);
      if (result.overview) onChange(result.overview);
      if (result.error) setError(result.error);
      else {
        setUseUsd(false);
        setAmount(null);
        setRequested(true);
      }
    } catch {
      setError(
        "Could not confirm the change. Check Strategy before trying again.",
      );
    }
  }

  return (
    <section className="card paid-panel">
      <h2>Monthly strategy budget</h2>
      <StrategyBudgetStatus overview={overview} />
      {!overview.strategy ? (
        <p>{AGENT_NAME} needs to write your strategy first.</p>
      ) : !overview.viewerCanApprove ? (
        <p>Only an owner or admin can change the budget.</p>
      ) : (
        <>
          <p>
            {AGENT_NAME} will update your strategy for approval. Enter zero to
            leave ads out. To stop a running campaign, pause it in Ads.
          </p>
          <form
            className="ads-actions"
            action={request}
            onChange={() => {
              setError(null);
              setRequested(false);
            }}
          >
            {currency && currency !== "USD" ? (
              <label>
                <input
                  type="checkbox"
                  name="useUsd"
                  checked={useUsd}
                  onChange={(event) => {
                    setUseUsd(event.target.checked);
                    setAmount(event.target.checked ? "" : null);
                  }}
                />{" "}
                Request a USD strategy budget for Google Ads
              </label>
            ) : null}
            {!currency ? (
              <label className="ads-form-field">
                Billing currency
                <input
                  name="currency"
                  value={billingCode}
                  onChange={(event) => setBillingCode(event.target.value)}
                  required
                  pattern="[A-Za-z]{3}"
                  maxLength={3}
                  placeholder="USD"
                />
              </label>
            ) : null}
            <label className="ads-form-field">
              Amount per month
              {requestedCurrency ? " (" + requestedCurrency + ")" : ""}
              <input
                type="number"
                inputMode="decimal"
                name="monthly"
                required
                min={0}
                max={10000000}
                step="any"
                value={amount ?? latest?.monthly ?? approved?.monthly ?? ""}
                onChange={(event) => setAmount(event.target.value)}
              />
            </label>
            <SubmitButton className="button">Request change</SubmitButton>
          </form>
          {error ? (
            <p className="alert" role="alert">
              {error}
            </p>
          ) : null}
          {requested ? (
            <p role="status">
              Budget request sent. Check Strategy for the update.
            </p>
          ) : null}
        </>
      )}
      <div>
        <ViewLink view="strategy" open={openView}>
          Review strategy
        </ViewLink>
      </div>
    </section>
  );
}
