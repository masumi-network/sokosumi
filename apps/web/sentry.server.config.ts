// This file configures the initialization of Sentry on the server.
// The config you add here will be used whenever the server handles a request.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";

import { getEnvPublicConfig } from "@/config/env.public";
import { webSentryDataCollection } from "@/lib/sentry/data-collection";
import { beforeSendServerEvent } from "@/lib/sentry/expected-request-errors";
import { redactForSentry } from "@/lib/sentry/redaction";

Sentry.init({
  dsn: getEnvPublicConfig().NEXT_PUBLIC_SENTRY_DSN,
  dataCollection: webSentryDataCollection,
  enhanceFetchErrorMessages: "report-only",

  // Define how likely traces are sampled. Adjust this value in production, or use tracesSampler for greater control.
  tracesSampleRate: 0.005,

  beforeSend: beforeSendServerEvent,
  beforeSendSpan: redactForSentry,

  // Setting this option to true will print useful information to the console while you're setting up Sentry.
  debug: false,
});
