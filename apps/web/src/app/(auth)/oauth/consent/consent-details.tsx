import {
  hasOAuthScope,
  isCmoMcpOnlyOAuthScope,
  OAUTH_SCOPE_CMO_MCP,
  OAUTH_SCOPE_CORE_API,
  OAUTH_SCOPE_MCP,
  OAUTH_SCOPE_OFFLINE_ACCESS,
} from "@sokosumi/utils";
import { ArrowUpRight, Check, Clock } from "lucide-react";
import { useTranslations } from "next-intl";

interface ConsentDetailsProps {
  clientName: string;
  scope: string | null;
  /**
   * The `redirect_uri` from the signed OAuth query. Core verifies the signature
   * when the person answers; a tampered value fails there.
   */
  redirectUri: string | null;
  /** From Core: the client has no owner (dynamic registration). */
  selfRegistered: boolean | undefined;
}

/** Who asks, what they get, and, for an unverified app, where you go next. */
export function ConsentDetails({
  clientName,
  scope,
  redirectUri,
  selfRegistered,
}: ConsentDetailsProps) {
  const t = useTranslations("App.Account.OAuthConsent");
  // Fail closed: only a client Core says has an owner skips the note.
  const unverified = selfRegistered !== false;
  const host = unverified ? readRedirectHost(redirectUri) : null;
  const requestsCmoMcp = hasOAuthScope(scope, OAUTH_SCOPE_CMO_MCP);
  const requestsOffline = hasOAuthScope(scope, OAUTH_SCOPE_OFFLINE_ACCESS);
  const cmoBranded = isCmoMcpOnlyOAuthScope(scope);

  if (cmoBranded) {
    return (
      <div className="space-y-3.5">
        <div className="border-border bg-muted rounded-xl border px-4 py-3">
          <p className="text-foreground text-sm font-semibold">{clientName}</p>
          <p className="text-muted-foreground mt-0.5 text-sm">
            {t("wantsCmoAccess")}
          </p>
          {host ? (
            <div className="border-border text-muted-foreground mt-2.5 flex items-center gap-1.5 border-t pt-2 text-xs">
              <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
              <p className="min-w-0 break-all">
                {t("cmoRedirectHost", { host })}
              </p>
            </div>
          ) : null}
        </div>

        {unverified ? (
          <div className="border-border bg-chart-3-quinary flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5">
            <span
              aria-hidden="true"
              className="border-foreground bg-semantic-warning text-semantic-warning-foreground mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border text-xs leading-none font-bold"
            >
              !
            </span>
            <p className="text-foreground text-xs leading-relaxed">
              {t("cmoUnverifiedNotice")}
            </p>
          </div>
        ) : null}

        {requestsCmoMcp || requestsOffline ? (
          <div className="divide-border border-border divide-y rounded-xl border">
            {requestsCmoMcp ? (
              <div className="flex items-start gap-3 px-3.5 py-3">
                <span
                  aria-hidden="true"
                  className="border-foreground bg-semantic-success text-semantic-success-foreground mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border"
                >
                  <Check className="size-3 stroke-[2.5]" />
                </span>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {t("cmoMcpAccessNotice")}
                </p>
              </div>
            ) : null}
            {requestsOffline ? (
              <div className="flex items-start gap-3 px-3.5 py-3">
                <span
                  aria-hidden="true"
                  className="border-control-border bg-muted text-muted-foreground mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border"
                >
                  <Clock className="size-3" />
                </span>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {t("offlineAccessNotice")}
                </p>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      <p className="mb-1 font-semibold">{clientName}</p>
      <p className="text-muted-foreground text-sm">{t("wantsAccess")}</p>
      {unverified ? (
        <p className="mt-2 text-sm">{t("unverifiedNotice")}</p>
      ) : null}
      {host ? (
        <p className="text-muted-foreground mt-1 text-sm">
          {t("redirectHost", { host })}
        </p>
      ) : null}
      {hasOAuthScope(scope, OAUTH_SCOPE_CORE_API) ? (
        <p className="text-muted-foreground mt-2 text-sm">
          {t("apiAccessNotice")}
        </p>
      ) : null}
      {hasOAuthScope(scope, OAUTH_SCOPE_MCP) ? (
        <p className="text-muted-foreground mt-2 text-sm">
          {t("mcpAccessNotice")}
        </p>
      ) : null}
      {requestsCmoMcp ? (
        <p className="text-muted-foreground mt-2 text-sm">
          {t("cmoMcpAccessNotice")}
        </p>
      ) : null}
      {requestsOffline ? (
        <p className="text-muted-foreground mt-2 text-sm">
          {t("offlineAccessNotice")}
        </p>
      ) : null}
    </div>
  );
}

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * Where the authorization code goes. A bare host only where the browser itself
 * delivers it there: `https:`, or `http:` on this computer. Any other scheme
 * hands the code to whichever app claims it, so `com.attacker://claude.ai`
 * keeps its scheme rather than reading as `claude.ai`.
 */
function readRedirectHost(redirectUri: string | null): string | null {
  if (!(redirectUri && URL.canParse(redirectUri))) {
    return null;
  }
  const url = new URL(redirectUri);
  const scheme = url.protocol.slice(0, -1);
  if (
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOOPBACK_HOSTNAMES.has(url.hostname))
  ) {
    return url.host;
  }
  return url.host ? `${scheme}://${url.host}` : scheme;
}
