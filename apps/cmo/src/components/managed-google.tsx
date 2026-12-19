"use client";

import "./onboarding/managed-google.css";

import type { CmoOverview } from "@sokosumi/core-client";
import { useCallback, useId, useRef, useState } from "react";
import { useLoaded } from "../hooks/effects/use-loaded";
import type {
  ManagedGoogleAds,
  ManagedGoogleState,
} from "../lib/managed-google";
import { strategyApproved } from "../lib/strategy";
import { money } from "./ads";
import { AdRenewal, ManagedFunding } from "./managed-funding";
import {
  GoogleApplication,
  GoogleVerification,
  type RunManagedAction,
  VerificationError,
} from "./managed-google-verification";
import { SubmitButton } from "./submit-button";

const STATUS = {
  new: "CMO sets up a new Google Ads account with Zernio. Google checks your business before you can run ads.",
  email: "Verify your email to send your application for review.",
  pending: "Your application is under review. You can come back later.",
  info: "Zernio needs more information.",
  rejected:
    "Your application was declined. Correct your details before applying again.",
  approved: "Your application was approved. Open your account to continue.",
  capacity: "Your request is in the queue. Check back later.",
  provisioning: "Zernio is setting up your account. Check back later.",
  documents: "Send the requested documents for verification.",
  google: "Finish verification with Google, then check your status here.",
  ready: "Your managed Google Ads account is ready.",
  paused: "Your Google Ads account is paused.",
  closed: "This account is closed. Contact support for help.",
  failed: "Setup failed. Contact support for help.",
  upload: "Check your application status.",
} satisfies Record<ManagedGoogleState["status"], string>;

interface Props {
  overview: CmoOverview;
  managedGoogleAds?: ManagedGoogleAds;
  onboarding?: {
    next: string;
    onContinue: () => void;
    onLimit?: ((amount: number) => void) | undefined;
  };
}

export function ManagedGoogle({
  overview,
  managedGoogleAds,
  onboarding,
}: Props) {
  if (!overview.viewerCanApprove || !managedGoogleAds) return null;
  return (
    <ManagedSetup
      key={overview.projectId}
      overview={overview}
      managedGoogleAds={managedGoogleAds}
      onboarding={onboarding}
    />
  );
}

function ManagedSetup({
  overview,
  managedGoogleAds,
  onboarding,
}: Props & { managedGoogleAds: ManagedGoogleAds }) {
  const limitHint = useId();
  const trackingHint = useId();
  const load = useCallback(
    () => managedGoogleAds({ action: "refresh" }),
    [managedGoogleAds],
  );
  const { value, setValue, loading, reload } = useLoaded(load);
  const state = value?.state;
  const [applying, setApplying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const run: RunManagedAction = async (request) => {
    if (busy.current || loading) return;
    busy.current = true;
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      await request(async (action) => {
        const result = await managedGoogleAds(action);
        if (!result.state || result.error) {
          throw new VerificationError(
            result.error ||
              "Could not confirm the change. Check status and try again.",
          );
        }
        if (action.action !== "upload") {
          setValue(
            action.action === "renewal" && state
              ? {
                  ...result,
                  state: { ...state, renewal: result.state.renewal },
                }
              : {
                  ...result,
                  state: {
                    ...result.state,
                    renewal: result.state.renewal ?? state?.renewal,
                  },
                },
          );
          if (action.action === "apply") setApplying(false);
          if (
            result.state.status === "email" &&
            (action.action === "resend" || action.action === "email")
          ) {
            setNotice("Check your inbox for a new code.");
          }
        }
        return result.state;
      });
    } catch (reason) {
      setError(
        reason instanceof VerificationError
          ? reason.message
          : "Could not confirm the change. Check your status before trying again.",
      );
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  const approved = (
    overview.approvedStrategy ??
    (strategyApproved(overview) ? overview.strategy : null)
  )?.ads;
  const suggested =
    approved?.currency === "USD" && approved.monthly > 0
      ? approved.monthly
      : undefined;
  const fresh = state?.status === "new" || state?.status === "rejected";
  const canFund =
    state?.status === "ready" ||
    (state?.status === "paused" && state.budgetPaused);
  const showSettings = editing || (fresh && !applying);
  const deadline = state?.deadline ? new Date(state.deadline) : null;

  async function save(form: FormData) {
    if (!state) return;
    const monthlyCapCents = Math.round(Number(form.get("limit")) * 100);
    const enabled = form.has("tracking");
    await run(async (send) => {
      if (
        !Number.isSafeInteger(monthlyCapCents) ||
        monthlyCapCents < 100 ||
        monthlyCapCents > 100_000_000
      ) {
        throw new VerificationError(
          "Enter a monthly limit between $1 and $1,000,000.",
        );
      }
      if (state.monthlyCapCents !== monthlyCapCents || state.budgetPaused)
        await send({ action: "limit", monthlyCapCents });
      if (state.tracking !== enabled)
        await send({ action: "tracking", enabled });
      onboarding?.onLimit?.(monthlyCapCents);
      setEditing(false);
      if (fresh) setApplying(true);
      else setNotice("Google Ads settings saved.");
    });
  }

  return (
    <section
      className="card ads-panel managed-google"
      aria-label="Managed Google Ads"
    >
      <div className="managed-google-head">
        <h2>Google Ads</h2>
        {!loading && (!fresh || error) ? (
          <button
            className="button button-ghost button-small"
            type="button"
            disabled={pending}
            onClick={() => {
              setError(null);
              setNotice(null);
              setEditing(false);
              setApplying(false);
              reload();
            }}
          >
            {state ? "Check status" : "Try again"}
          </button>
        ) : null}
      </div>
      {loading ? (
        <p role="status">Checking your account…</p>
      ) : !state ? (
        <p className="alert" role="alert">
          {value?.error || "Could not check your account. Try again."}
        </p>
      ) : (
        <>
          {!applying || !fresh ? (
            <p role="status">
              {state.status === "rejected" && state.message
                ? `${STATUS.rejected} `
                : null}
              {state.message || STATUS[state.status]}
            </p>
          ) : null}
          {fresh && !onboarding && !applying ? (
            <p className="note">
              Ads in a previous Google account may still be running. Check them
              in Google Ads before launching replacements.
            </p>
          ) : null}
          {deadline && Number.isFinite(deadline.getTime()) ? (
            <p className="note">
              {state.status === "email" ? "Code expires" : "Verify by"}{" "}
              <time dateTime={deadline.toISOString()}>
                {deadline.toLocaleString()}
              </time>
            </p>
          ) : null}
          {!suggested && (showSettings || canFund) ? (
            <p className="note">
              Before launching, request a USD budget under Monthly strategy
              budget and approve the updated strategy.
            </p>
          ) : null}
          {showSettings ? (
            <form
              className="ads-panel"
              aria-label="Google Ads spending"
              action={save}
              onReset={(event) => event.preventDefault()}
            >
              <label className="ads-form-field">
                Monthly spending limit (USD)
                <input
                  aria-describedby={limitHint}
                  type="number"
                  name="limit"
                  inputMode="decimal"
                  min={1}
                  max={1000000}
                  step="0.01"
                  required
                  defaultValue={
                    state.monthlyCapCents == null
                      ? suggested
                      : state.monthlyCapCents / 100
                  }
                />
              </label>
              <p id={limitHint} className="note">
                {canFund
                  ? "Lowering the limit pauses running Google ads."
                  : "Setting a limit is free. The marketing budget add-on is optional. Ads only start after approval."}
              </p>
              <label>
                <input
                  aria-describedby={trackingHint}
                  name="tracking"
                  type="checkbox"
                  defaultChecked={state.tracking}
                />{" "}
                Add campaign tags to my landing page links
              </label>
              <p id={trackingHint} className="note">
                See which new ads bring visitors to your site.
              </p>
              <div className="ads-actions">
                <SubmitButton className="button">
                  {fresh
                    ? onboarding
                      ? "Continue to setup"
                      : "Set up Google ads"
                    : "Save settings"}
                </SubmitButton>
                {editing ? (
                  <button
                    className="button button-ghost"
                    type="button"
                    disabled={pending}
                    onClick={() => setEditing(false)}
                  >
                    Cancel changes
                  </button>
                ) : null}
              </div>
            </form>
          ) : (
            <>
              {fresh || canFund ? (
                <div className="ads-actions">
                  <span>
                    {state.monthlyCapCents == null
                      ? "No monthly limit set"
                      : `Spending limit ${money(state.monthlyCapCents / 100, "USD")} a month`}{" "}
                    · Tags {state.tracking ? "on" : "off"}
                  </span>
                  <button
                    type="button"
                    disabled={pending}
                    className="button button-ghost button-small"
                    onClick={() => setEditing(true)}
                  >
                    Edit limit and tags
                  </button>
                </div>
              ) : null}
              {!fresh ? (
                <GoogleVerification
                  key={state.question ?? state.email ?? state.status}
                  state={state}
                  run={run}
                />
              ) : null}
              {state.budgetPaused && state.monthlyCapCents ? (
                <p className="note">
                  After adding money, save your limit again to apply the funded
                  amount. Resume each ad separately in Ads.
                </p>
              ) : null}
              {canFund ? (
                <ManagedFunding
                  state={state}
                  managedGoogleAds={managedGoogleAds}
                />
              ) : null}
            </>
          )}
          {state.renewal && !onboarding ? (
            <AdRenewal
              key={state.renewal.nextCents}
              renewal={state.renewal}
              pending={pending}
              onChange={(amountCents) =>
                run(async (send) => {
                  await send({ action: "renewal", amountCents });
                  setNotice("Your next monthly payment has been updated.");
                })
              }
            />
          ) : null}
          {fresh && applying ? (
            <div hidden={editing}>
              <GoogleApplication website={overview.websiteUrl} run={run} />
            </div>
          ) : null}
        </>
      )}
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      <div className="ads-actions">
        {onboarding ? (
          <button
            type="button"
            className="button button-ghost"
            disabled={pending}
            onClick={onboarding.onContinue}
          >
            {!state || (state.status === "new" && !applying)
              ? "Skip ads for now"
              : `Continue to ${onboarding.next}`}
          </button>
        ) : null}
      </div>
    </section>
  );
}
