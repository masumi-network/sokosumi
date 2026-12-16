"use client";

import type { CmoMeasurement, CmoSeo } from "@sokosumi/core-client";
import { X } from "lucide-react";
import { type ComponentProps, useId, useRef } from "react";
import { useModalDialog } from "../hooks/effects/use-modal-dialog";
import { usePopupPresence } from "../hooks/effects/use-popup-presence";
import { hostOf } from "./brand-profile";
import { MeasureFunnel } from "./strategy-core";
import "./google-connections.css";

interface GoogleProps {
  sources: CmoMeasurement[];
  onConnect: ComponentProps<typeof MeasureFunnel>["onConnect"];
  measureError?: string | null;
}

export function GoogleConnections({
  sources,
  onConnect,
  measureError,
  seo,
}: GoogleProps & { seo?: CmoSeo }) {
  const google = sources
    .filter(
      (source) =>
        source.provider === "google_analytics" ||
        source.provider === "google_search_console",
    )
    .map((source) => {
      if (!seo || source.provider !== "google_search_console") return source;
      // The SEO read also checks that the account can see this particular site.
      switch (seo.searchConsole.status) {
        case "no_property":
          return {
            ...source,
            status: "reconnect" as const,
            measures: `Add ${hostOf(seo.websiteUrl)} in Search Console or connect an account that has access.`,
          };
        case "unavailable":
          return {
            ...source,
            status: "reconnect" as const,
            measures:
              "Search Console didn’t respond. Cuso will try again on your next visit.",
          };
        case "connected":
          return { ...source, status: "connected" as const };
        case "not_connected":
          return source.status === "pending"
            ? source
            : { ...source, status: "none" as const };
      }
    });
  const ready = google.every((source) => source.status === "connected");
  if (!google.length) return null;
  return (
    <div className="google-sources" data-ready={ready && !!seo}>
      {google.some((source) => source.readOnly) ? (
        <p className="note">
          This test copy uses the original Cuso’s Google connections.
        </p>
      ) : !ready || !seo ? (
        <p className="note">
          Connect one or both to see how people find your site. The weekly audit
          always checks public pages.
        </p>
      ) : null}
      <MeasureFunnel
        sources={google}
        onConnect={onConnect}
        measureError={measureError}
      />
    </div>
  );
}

export function GoogleSetupDialog({
  open,
  onClose,
  ...props
}: GoogleProps & {
  open: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const generation = useRef(0);
  function dismiss() {
    generation.current++;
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
      <GoogleConnections
        {...props}
        onConnect={async (provider) => {
          const started = generation.current;
          const result = await props.onConnect(provider);
          // The founder may have dismissed setup and resumed answering questions.
          return ref.current?.open && generation.current === started
            ? result
            : { url: null, error: null };
        }}
      />
      <button
        type="button"
        className="button button-secondary button-small"
        onClick={dismiss}
      >
        Back to setup
      </button>
    </dialog>
  );
}
