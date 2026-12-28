"use client";

import type {
  CmoAuditAccess,
  CmoMeasurement,
  CmoSeo,
} from "@sokosumi/core-client";
import { X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useModalDialog } from "../hooks/effects/use-modal-dialog";
import { usePopupPresence } from "../hooks/effects/use-popup-presence";
import {
  type AuditChoice,
  type GoogleSource,
  googleAuditScope,
  missingGoogleSources,
  selectedGoogleSources,
} from "../lib/google-setup";
import { hostOf } from "./brand-profile";
import { GoogleSetupFields } from "./onboarding/google-setup-fields";
import { MeasureFunnel } from "./strategy-core";
import { SubmitButton } from "./submit-button";
import "./google-connections.css";

interface GoogleProps {
  sources: CmoMeasurement[];
  onConnect: (
    provider: CmoMeasurement["provider"],
    alsoSearchConsole: boolean,
    audit?: AuditChoice,
  ) => Promise<{ url: string | null; error: string | null }>;
  measureError?: string | null;
}

async function requestGoogle(
  form: FormData,
  onConnect: GoogleProps["onConnect"],
  sources: CmoMeasurement[],
) {
  const selected = selectedGoogleSources(form);
  if (!selected[0]) return { url: null, error: "Select a service to connect." };
  try {
    return await onConnect(
      selected[0],
      selected.length === 2,
      googleAuditScope(selected, sources),
    );
  } catch {
    return { url: null, error: "Could not connect. Try again." };
  }
}

export function GoogleConnections({
  sources,
  onConnect,
  measureError,
  seo,
  onAuditAccess,
}: GoogleProps & {
  seo: CmoSeo;
  onAuditAccess?: (access: CmoAuditAccess) => Promise<string | null>;
}) {
  const [error, setError] = useState(measureError);
  const google = sources
    .filter(
      (source) =>
        source.provider === "google_analytics" ||
        source.provider === "google_search_console",
    )
    .map((source) => {
      if (source.provider !== "google_search_console") return source;
      // The SEO read also checks that the account can see this particular site.
      if (seo.searchConsole.status === "connected")
        return { ...source, status: "connected" as const };
      if (seo.searchConsole.status === "no_property")
        return {
          ...source,
          status: "none" as const,
          measures: `Add ${hostOf(seo.websiteUrl)} in Search Console or connect an account that has access.`,
        };
      // A temporary read failure is not a request for fresh consent.
      return source;
    });
  const ready = google.every((source) => source.status === "connected");
  if (!google.length) return null;
  const canConnect = missingGoogleSources(google).length > 0;
  const reuse =
    seo.googleAuditAccess === "public" &&
    seo.searchConsole.status === "connected";
  const canManage = !google.some((s) => s.readOnly) && onAuditAccess;
  async function updateAccess(access: CmoAuditAccess) {
    if (!onAuditAccess) return;
    setError(null);
    setError(
      await onAuditAccess(access).catch(
        () => "Could not update SEO Bot access. Try again.",
      ),
    );
  }
  async function connect(form: FormData) {
    setError(null);
    const result = await requestGoogle(form, onConnect, google);
    if (result.url) window.location.assign(result.url);
    else setError(result.error);
  }
  return (
    <div className="google-sources" data-ready={ready}>
      {google.some((source) => source.readOnly) ? (
        <p className="note">
          This test copy uses the original Cuso’s Google connections.
        </p>
      ) : null}
      {seo.searchConsole.status === "unavailable" ? (
        <p className="note">
          Search Console didn’t respond. Cuso will try again on your next visit.
        </p>
      ) : null}
      {canConnect ? (
        <form action={connect} aria-label="Connect Google">
          <GoogleSetupFields
            sources={google}
            {...(reuse &&
              canManage && {
                onShareSearch: () => updateAccess("search_console"),
              })}
            searchConsoleMismatch={seo.searchConsole.status === "no_property"}
          />
        </form>
      ) : (
        <MeasureFunnel
          sources={google}
          onConnect={(provider) => onConnect(provider, false)}
        />
      )}
      {canManage && reuse && ready ? (
        <form
          className="google-audit-access"
          aria-label="Use connected Google accounts"
          action={() => updateAccess("both")}
        >
          <small className="note">
            Use your connected Google data for this site’s SEO audits. Your team
            can see the results.
          </small>
          <SubmitButton className="button button-secondary button-small">
            Use connected accounts
          </SubmitButton>
        </form>
      ) : null}
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function GoogleSetupDialog({
  open,
  onClose,
  sources,
  onConnect,
  measureError,
  initial,
}: GoogleProps & {
  initial?: readonly GoogleSource[] | undefined;
  open: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const generation = useRef(0);
  const [error, setError] = useState(measureError);
  async function connect(form: FormData) {
    setError(null);
    const started = generation.current;
    const result = await requestGoogle(form, onConnect, sources);
    // The founder may have dismissed setup and resumed answering questions.
    if (!ref.current?.open || generation.current !== started) return;
    if (result.url) window.location.assign(result.url);
    else if (result.error) setError(result.error);
    else dismiss();
  }
  function dismiss() {
    generation.current++;
    setError(null);
    onClose();
  }
  useModalDialog(ref, open, dismiss);
  const present = usePopupPresence(open, ref);
  if (!present) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby={title}
      className="google-dialog"
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="google-heading">
        <h2 id={title}>Google connections</h2>
        <button
          type="button"
          className="sheet-close"
          aria-label="Close"
          onClick={dismiss}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      {error ? (
        <p role="alert" className="alert">
          {error}
        </p>
      ) : null}
      <form action={connect}>
        <GoogleSetupFields
          sources={sources}
          initial={initial}
          onDismiss={dismiss}
        />
      </form>
    </dialog>
  );
}
