import type { CmoMeasurement } from "@sokosumi/core-client";
import { type NextRequest, NextResponse } from "next/server";
import { auditChoice, auditCookie } from "../../../lib/google-audit-intent";

import {
  googlePairCookie,
  missingGoogleSources,
} from "../../../lib/google-setup";
import {
  connectMeasurement,
  finalizeMeasurement,
  loadOverview,
  setAuditAccess,
} from "../../cmo-actions";

const PROVIDERS: CmoMeasurement["provider"][] = [
  "google_analytics",
  "google_search_console",
  "shopify",
];

/** The app page a connect started on, which the founder returns to. */
const IN_APP = new Map([
  ["app", "/results"],
  ["seo", "/seo"],
  ["channels", "/channels"],
]);

function isProvider(value: string | null): value is CmoMeasurement["provider"] {
  return PROVIDERS.includes(value as CmoMeasurement["provider"]);
}

/** Composio sends the founder back here; finish the connection, then return to where it started. */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const provider = params.get("provider");
  const failed =
    params.has("error") ||
    /fail|error|cancel|denied/i.test(params.get("status") ?? "");
  const sessionUri = params.get("session_uri") ?? params.get("sessionUri");
  // The Project the connect started from; without it nothing is finished.
  const project = params.get("project");
  let connected =
    project && isProvider(provider) && !failed
      ? await finalizeMeasurement(project, provider, sessionUri).catch(
          () => false,
        )
      : false;
  const from = params.get("from");
  const page = from ? IN_APP.get(from) : undefined;
  // From Launch the founder returns to Launch, which is where Core has them.
  const back = new URL(page ?? "/", request.nextUrl);
  if (
    (from === "research" ||
      (from === "seo" && (params.has("pair") || params.has("audit")))) &&
    project &&
    (provider === "google_analytics" || provider === "google_search_console")
  ) {
    const audit = await auditChoice(request, project, provider, from);
    const pair = params.get("pair");
    const cookie = googlePairCookie(project);
    const both =
      provider === "google_analytics" &&
      !!pair &&
      request.cookies.get(cookie)?.value === pair;
    let retry: string = both ? "both" : provider;
    let auditError = Boolean(audit && pair && !both);
    if (connected) {
      // A completed handoff may still be pending. Only an active account counts.
      const overview = await loadOverview(project).catch(() => null);
      connected = !!overview?.measurement.some(
        (source) =>
          source.provider === provider && source.status === "connected",
      );
      const needsSearchConsole =
        provider === "google_analytics" &&
        pair &&
        overview &&
        (from === "seo" ||
          missingGoogleSources(overview.measurement).includes(
            "google_search_console",
          ));
      if (from === "research" && connected && needsSearchConsole && !both) {
        // An expired setup can offer the next service, but cannot open it automatically.
        back.searchParams.set("from", "research");
        back.searchParams.set("retry", "google_search_console");
      }
      if (connected && needsSearchConsole && both) {
        retry = "google_search_console";
        const next = await (audit
          ? connectMeasurement(
              project,
              "google_search_console",
              from,
              false,
              audit,
            )
          : connectMeasurement(project, "google_search_console", from)
        ).catch(() => null);
        if (next?.url) {
          const response = NextResponse.redirect(next.url);
          response.cookies.delete(cookie);
          return response;
        }
        connected = !!next && !next.error;
      } else if (connected && audit && (!pair || both)) {
        auditError = !!(await setAuditAccess(project, audit).catch(
          () => "failed",
        ));
      }
    }
    if (connected && (auditError || (params.has("audit") && !audit))) {
      back.searchParams.set("measure", "audit");
      if (from === "research") back.searchParams.set("from", "research");
    }
    if (!connected) {
      if (from === "research") back.searchParams.set("from", "research");
      back.searchParams.set("measure", "failed");
      if (from === "research") back.searchParams.set("retry", retry);
    }
    back.searchParams.set("project", project);
    const response = NextResponse.redirect(back);
    if (both) response.cookies.delete(cookie);
    if (audit) response.cookies.delete(auditCookie(project));
    return response;
  }
  if (!connected) back.searchParams.set("measure", "failed");
  if (project) back.searchParams.set("project", project);
  return NextResponse.redirect(back);
}
