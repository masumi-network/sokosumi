"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { META_ADS_OFFERED } from "@sokosumi/utils";
import { useState } from "react";
import { AGENT_NAME } from "../../lib/agent";
import type { View } from "../../lib/views";
import { type AdAccounts, type AdActions, money } from "../ads";
import { SubmitButton } from "../submit-button";
import { ViewLink } from "./view-link";

type MetaAccount = AdAccounts[number]["account"];

/**
 * The owner's own Meta ad account: they set it up and pay Meta directly, in
 * the account's currency. The budget here is what Cuso may spend in it.
 */
export function MetaBudget({
  overview,
  accounts,
  loading,
  setMetaAdBudget,
  onChange,
  onSaved,
  openView,
}: {
  overview: CmoOverview;
  accounts: AdAccounts | null;
  loading: boolean;
  setMetaAdBudget: AdActions["setMetaAdBudget"];
  onChange: (overview: CmoOverview) => void;
  onSaved: () => void;
  openView: (view: View) => void;
}) {
  const meta =
    accounts
      ?.map(({ account }) => account)
      .filter((account) => account.provider === "meta_ads") ?? [];
  const connected = overview.adProviders.includes("meta_ads");
  if (!META_ADS_OFFERED && !connected) return null;
  return (
    <section className="card paid-panel" aria-label="Meta Ads budget">
      <div>
        <span className="budget-kicker">Your own account</span>
        <h2>Meta Ads</h2>
      </div>
      <p className="muted">
        {connected
          ? `You pay Meta directly. ${AGENT_NAME} writes and tunes the ads inside the budget you set here.`
          : `Meta ads run in your own Meta ad account, and you pay Meta directly. Connect it and ${AGENT_NAME} writes and tunes the ads.`}
      </p>
      {!connected ? (
        <ViewLink
          className="button button-secondary"
          view="channels"
          open={openView}
        >
          Connect Meta
        </ViewLink>
      ) : loading ? (
        <p className="muted" role="status">
          Reading your ad account…
        </p>
      ) : !meta.length ? (
        <p className="muted">Could not read your Meta ad account.</p>
      ) : (
        meta.map((account) => (
          <MetaAccountBudget
            key={account.id}
            account={account}
            save={overview.viewerCanApprove ? setMetaAdBudget : undefined}
            onChange={onChange}
            onSaved={onSaved}
          />
        ))
      )}
    </section>
  );
}

function MetaAccountBudget({
  account,
  save,
  onChange,
  onSaved,
}: {
  account: MetaAccount;
  save: AdActions["setMetaAdBudget"];
  onChange: (overview: CmoOverview) => void;
  onSaved: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const budget = account.monthlyBudget ?? 0;

  async function submit(form: FormData) {
    if (!save) return;
    setError(null);
    setSaved(false);
    const result = await save(account.id, Number(form.get("monthly"))).catch(
      () => ({
        overview: null,
        error: "Could not confirm the change. Reload before trying again.",
      }),
    );
    if (result.overview) onChange(result.overview);
    if (result.error) setError(result.error);
    else {
      setSaved(true);
      onSaved();
    }
  }

  return (
    <>
      <span className="tag">
        {account.name} · bills in {account.currency}
      </span>
      {save ? (
        <form
          className="ads-actions"
          action={submit}
          onChange={() => {
            setError(null);
            setSaved(false);
          }}
        >
          <label className="ads-form-field">
            Monthly budget ({account.currency})
            <input
              type="number"
              inputMode="decimal"
              name="monthly"
              required
              min={0}
              max={10000000}
              step="0.01"
              defaultValue={budget || ""}
            />
          </label>
          <SubmitButton className="button button-secondary">Save</SubmitButton>
        </form>
      ) : (
        <p>
          {budget
            ? `${money(budget, account.currency)} a month`
            : "No monthly budget set."}{" "}
          Only an owner or admin can change it.
        </p>
      )}
      <p className="note">
        {budget
          ? "Paid by you, to Meta. Lowering it does not pause running ads: set the spending limit in your connected Meta ad account."
          : "Meta ads launch once you set a budget. Paid by you, to Meta: set the spending limit in your connected Meta ad account."}
      </p>
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
      {saved ? <p role="status">Meta budget saved.</p> : null}
    </>
  );
}
