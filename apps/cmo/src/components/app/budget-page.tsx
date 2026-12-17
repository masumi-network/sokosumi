"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { useState } from "react";
import { AGENT_NAME } from "../../lib/agent";
import { strategyApproved } from "../../lib/strategy";
import type { View } from "../../lib/views";
import { money } from "../ads";
import { SubmitButton } from "../submit-button";
import type { CmoAppActions } from "./cmo-app";
import { PageLead } from "./page-lead";
import { ViewLink } from "./view-link";

export function BudgetPage({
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
  const writing =
    overview.work?.kind === "strategy" && overview.work.status === "running";
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const [amount, setAmount] = useState<string | null>(null);
  const [billingCode, setBillingCode] = useState("");

  async function request(form: FormData) {
    const monthly = Number(form.get("monthly"));
    const code = currency ?? String(form.get("currency")).toUpperCase();
    setError(null);
    setRequested(false);
    if (monthly === latest?.monthly && latest.setByOwner) {
      setError("Enter a different monthly amount.");
      return;
    }
    try {
      const result = await setAdBudget(monthly, code);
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
    <>
      <PageLead
        kicker="Advertising"
        title="Ad budget"
        line={
          approved?.monthly
            ? `Approved budget of ${money(approved.monthly, approved.currency)} a month across Google and Meta.`
            : "No ad budget approved."
        }
      >
        <ViewLink
          view="ads"
          className="button button-secondary"
          open={openView}
        >
          View ads
        </ViewLink>
      </PageLead>
      <div className="page-body">
        <section className="card ads-panel">
          <h2>Monthly budget</h2>
          {writing ? (
            <p role="status">{AGENT_NAME} is updating your strategy.</p>
          ) : latest && !strategyApproved(overview) ? (
            <p>
              Awaiting approval · {money(latest.monthly, latest.currency)} a
              month
            </p>
          ) : null}
          {!overview.strategy ? (
            <p>{AGENT_NAME} needs to write your strategy first.</p>
          ) : !overview.viewerCanApprove ? (
            <p>Only an owner or admin can change the budget.</p>
          ) : (
            <>
              <p>
                {AGENT_NAME} will update your strategy for approval. Enter zero
                to leave ads out. To stop a running campaign, pause it in Ads.
              </p>
              <form
                className="ads-actions"
                action={request}
                onChange={() => {
                  setError(null);
                  setRequested(false);
                }}
              >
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
                      placeholder="EUR"
                    />
                  </label>
                ) : null}
                <label className="ads-form-field">
                  Amount per month{currency ? " (" + currency + ")" : ""}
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
        <p className="note">
          You pay Google or Meta directly. When you start an ad, {AGENT_NAME}{" "}
          checks that the daily budgets together fit within one thirtieth of the
          approved monthly amount. Actual spend depends on delivery.
        </p>
      </div>
    </>
  );
}
