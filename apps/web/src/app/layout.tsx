import "./globals.css";

import * as Sentry from "@sentry/nextjs";
import { DEFAULT_LOCALE } from "@sokosumi/utils";
import { Loader2 } from "lucide-react";
import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { Suspense } from "react";

import { AnalyticsUserId } from "@/components/analytics/analytics-user-id";
import { ClientAnalytics } from "@/components/analytics/client-analytics";
import { ConsentModeInit } from "@/components/analytics/consent-mode-init";
import { CookieBannerGate } from "@/components/analytics/cookie-banner-gate";
import { GoogleTags } from "@/components/analytics/google-tags";
import { TelemetryBoundary } from "@/components/analytics/telemetry-boundary";
import { DeploymentRefreshHandler } from "@/components/deployment-refresh-handler";
import { DynamicTypeRootCap } from "@/components/dynamic-type-root-cap";
import { NavigationProgress } from "@/components/navigation-progress.client";
import { ApplePwaHead } from "@/components/pwa/apple-pwa-head";
import { getEnvPublicConfig } from "@/config/env.public";
import { ThemeProvider } from "@/contexts/theme-context";
import { APP_VIEWPORT_BASE } from "@/lib/app-viewport";

import { RootIntlTree } from "./components/root-intl-tree";

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  fallback: ["sans-serif"],
  variable: "--font-inter",
});

/**
 * Root viewport. Safe-area padding for notched / PWA chrome lives in app
 * shells (`app-shell-safe-area.ts`). Scale lock + fit cover: `APP_VIEWPORT_BASE`.
 * Chat layout spreads the same base and adds `interactiveWidget`.
 */
export const viewport: Viewport = {
  ...APP_VIEWPORT_BASE,
};

export function generateMetadata(): Metadata {
  return {
    robots: {
      index: false,
      follow: false,
    },
    other: {
      ...Sentry.getTraceData(),
    },
  };
}

/**
 * What shows until the page streams in. It must stay visible: WebKit runs no
 * `requestAnimationFrame` while a document shows nothing, and React reveals
 * streamed content from one, so an empty box keeps iOS Safari blank until every
 * script has loaded. Over 32 by 32 px, opaque from the first frame, and no
 * brand mark, because CMO sign-in and newsletter embeds share this layout.
 */
function RootFallback() {
  return (
    <div className="bg-background flex min-h-dvh items-center justify-center">
      <Loader2
        aria-hidden
        className="text-muted-foreground size-12 animate-spin motion-reduce:animate-pulse"
      />
    </div>
  );
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const gtmId = getEnvPublicConfig().NEXT_PUBLIC_GOOGLE_TAG_MANAGER_ID;
  const gaId = getEnvPublicConfig().NEXT_PUBLIC_GOOGLE_ANALYTICS_ID;
  // Consent gates BOTH Google tags. Keying the banner off gtmId alone meant a
  // GA-only deploy loaded Analytics with no consent init and no way to refuse.
  const analyticsEnabled = Boolean(gtmId || gaId);

  return (
    <html
      lang={DEFAULT_LOCALE}
      suppressHydrationWarning
      className={`${inter.className} ${inter.variable}`}
    >
      <head>
        <ApplePwaHead />
      </head>
      <body className="bg-background min-h-dvh max-w-dvw antialiased">
        {/* Consent Mode (denied by default) MUST be set before GTM loads. Kept
            outside TelemetryBoundary so documents booting on blocked routes
            still seed the denied default without making network requests. */}
        {analyticsEnabled && <ConsentModeInit />}
        <Suspense fallback={null}>
          <TelemetryBoundary>
            <GoogleTags gtmId={gtmId} gaId={gaId} />
          </TelemetryBoundary>
        </Suspense>
        <DynamicTypeRootCap />
        <NuqsAdapter>
          <ThemeProvider>
            <Suspense fallback={<RootFallback />}>
              <RootIntlTree>
                <NavigationProgress>{children}</NavigationProgress>
                {analyticsEnabled && <CookieBannerGate />}
              </RootIntlTree>
            </Suspense>
          </ThemeProvider>
        </NuqsAdapter>
        <Suspense fallback={null}>
          <TelemetryBoundary>
            <ClientAnalytics />
            {analyticsEnabled && <AnalyticsUserId />}
          </TelemetryBoundary>
        </Suspense>
        <DeploymentRefreshHandler />
      </body>
    </html>
  );
}
