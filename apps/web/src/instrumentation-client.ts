import * as Sentry from "@sentry/nextjs";
import { getEnvPublicConfig } from "@/config/env.public";
import { SENTRY_TUNNEL_PATH } from "@/config/sentry-tunnel";
import {
  hideSearchOnLoad,
  hideSearchOnNavigation,
  replayWithoutSearch,
} from "@/lib/analytics/mailbox-search";
import { notifyNavigationStart } from "@/lib/navigation/navigation-start";
import { ablyAuthSessionIgnoreErrors } from "@/lib/sentry/ably-auth-session-errors";
import { ablyChannelLifecycleIgnoreErrors } from "@/lib/sentry/ably-channel-lifecycle-errors";
import { webSentryDataCollection } from "@/lib/sentry/data-collection";
import { expectedClientNoiseIgnoreErrors } from "@/lib/sentry/expected-request-errors";
import { redactForSentry } from "@/lib/sentry/redaction";
import {
  browserHistoryRateLimitIgnoreErrors,
  firefoxBridgeIgnoreErrors,
  inAppBrowserIgnoreErrors,
  transientStreamIgnoreErrors,
} from "@/lib/sentry/third-party-browser-environment-errors";
import { thirdPartyDomMutationIgnoreErrors } from "@/lib/sentry/third-party-dom-mutation-errors";
import {
  bareNetworkErrorIgnoreErrors,
  beforeSendClientEvent,
  thirdPartyAnalyticsDenyUrls,
  thirdPartyAnalyticsIgnoreErrors,
  thirdPartyScriptDenyUrls,
} from "@/lib/sentry/third-party-fetch-errors";
import { thirdPartyWalletIgnoreErrors } from "@/lib/sentry/third-party-wallet-errors";

Sentry.init({
  dsn: getEnvPublicConfig().NEXT_PUBLIC_SENTRY_DSN,
  // Same-origin, so ad-blockers keep reports: `app/relay/route.ts` forwards them.
  tunnel: SENTRY_TUNNEL_PATH,
  dataCollection: webSentryDataCollection,
  enhanceFetchErrorMessages: "report-only",

  denyUrls: [...thirdPartyAnalyticsDenyUrls, ...thirdPartyScriptDenyUrls],
  ignoreErrors: [
    ...thirdPartyDomMutationIgnoreErrors,
    ...thirdPartyAnalyticsIgnoreErrors,
    ...thirdPartyWalletIgnoreErrors,
    ...inAppBrowserIgnoreErrors,
    ...firefoxBridgeIgnoreErrors,
    ...browserHistoryRateLimitIgnoreErrors,
    ...transientStreamIgnoreErrors,
    ...bareNetworkErrorIgnoreErrors,
    ...ablyChannelLifecycleIgnoreErrors,
    ...ablyAuthSessionIgnoreErrors,
    ...expectedClientNoiseIgnoreErrors,
  ],
  beforeSend: beforeSendClientEvent,
  beforeSendSpan: redactForSentry,

  integrations: replayWithoutSearch(() => Sentry.replayIntegration({})),

  tracesSampleRate: 0.005,

  replaysSessionSampleRate: 0.005,

  replaysOnErrorSampleRate: 1.0,

  debug: false,
});

hideSearchOnLoad();

export function onRouterTransitionStart(url: string, navigationType: string) {
  try {
    hideSearchOnNavigation(url);
    Sentry.captureRouterTransitionStart(url, navigationType);
  } finally {
    notifyNavigationStart(url);
  }
}
