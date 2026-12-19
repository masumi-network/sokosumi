"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { useState } from "react";
import { managedBudget } from "../../lib/ads";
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
    <p>Awaiting approval · {money(managedBudget(latest), "USD")} a month</p>
  ) : null;
}

/**
 * The strategy's monthly budget for fully managed ads, in US dollars, and the
 * form that asks for another.
 */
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
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const [amount, setAmount] = useState<string | null>(null);

  async function request(form: FormData) {
    const monthly = Number(form.get("monthly"));
    setError(null);
    setRequested(false);
    if (
      monthly === latest?.monthly &&
      latest.setByOwner &&
      latest.currency === "USD"
    ) {
      setError("Enter a different monthly amount.");
      return;
    }
    try {
      const result = await setAdBudget(monthly);
      if (result.overview) onChange(result.overview);
      if (result.error) setError(result.error);
      else {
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
      <h2>Managed ads budget</h2>
      <StrategyBudgetStatus overview={overview} />
      {!overview.strategy ? (
        <p>{AGENT_NAME} needs to write your strategy first.</p>
      ) : !overview.viewerCanApprove ? (
        <p>Only an owner or admin can change the budget.</p>
      ) : (
        <>
          <p>
            {AGENT_NAME} will update your strategy for approval. Enter zero to
            leave fully managed ads out. To stop a running campaign, pause it in
            Ads.
          </p>
          <form
            className="ads-actions"
            action={request}
            onChange={() => {
              setError(null);
              setRequested(false);
            }}
          >
            <label className="ads-form-field">
              Monthly budget (USD)
              <input
                type="number"
                inputMode="decimal"
                name="monthly"
                required
                min={0}
                max={10000000}
                step="any"
                value={
                  amount ??
                  (latest
                    ? managedBudget(latest)
                    : approved
                      ? managedBudget(approved)
                      : "")
                }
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
