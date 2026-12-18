"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { NEWSLETTER_EMBED_PATH } from "@/config/document-security-headers";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { useLayoutMutationObserver } from "@/hooks/effects/use-mutation-observer";
import { useResizeObserver } from "@/hooks/effects/use-resize-observer";
import { MOBILE_BREAKPOINT } from "@/hooks/use-mobile";
import {
  applyConsentMode,
  CONSENT_CHANGE_EVENT,
  type ConsentChoice,
  readConsent,
  writeConsent,
} from "@/lib/analytics/consent";
import {
  authProductName,
  buildSignedOAuthQueryFromSearchParams,
  oauthRequestBrand,
} from "@/lib/auth/auth.utils";
import { cn } from "@/lib/utils";

const COOKIE_POLICY_URL = "https://www.sokosumi.com/legal/cookie-policy";

/** Reopen the preferences panel from anywhere (e.g. a footer link). */
const OPEN_CONSENT_EVENT = "sokosumi:open-consent";

/** Reopen the preferences panel from anywhere (e.g. a footer link). */
export function openConsentPreferences() {
  window.dispatchEvent(new Event(OPEN_CONSENT_EVENT));
}

/** Desktop app chrome reserves a left sidebar; align to that column, not the viewport. */
export function mainChromeLeftPx(
  viewportWidth: number,
  sidebarGapWidth: number | null,
): number {
  if (viewportWidth < MOBILE_BREAKPOINT) return 0;
  return sidebarGapWidth ?? 0;
}

function getSidebarGap(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-slot=sidebar-gap]");
}

function subscribeConsent(onStoreChange: () => void): () => void {
  window.addEventListener(CONSENT_CHANGE_EVENT, onStoreChange);
  return () => window.removeEventListener(CONSENT_CHANGE_EVENT, onStoreChange);
}

function getBrowserHasConsent(): boolean {
  return readConsent() !== null;
}

/**
 * Self-built cookie banner (no third-party CMP). Records the visitor's choice
 * in the shared `.sokosumi.com` cookie and flips Google Consent Mode v2
 * accordingly. The denied-by-default state is set earlier by <ConsentModeInit>,
 * before GTM loads. See apps/web/TRACKING.md.
 */
export function CookieBanner({
  initialVisible = false,
}: {
  /** The server's read of the consent cookie: true when nobody decided yet. */
  initialVisible?: boolean;
}) {
  const t = useTranslations("CookieConsent");
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [chromeLeftPx, setChromeLeftPx] = useState(0);
  const [sidebarGap, setSidebarGap] = useState<HTMLElement | null>(null);
  const sidebarGapRef = useLatestRef(sidebarGap);
  const hasBrowserConsent = useSyncExternalStore(
    subscribeConsent,
    getBrowserHasConsent,
    () => !initialVisible,
  );
  const [visibleOverride, setVisibleOverride] = useState<boolean | null>(null);
  const visible = visibleOverride ?? (initialVisible || !hasBrowserConsent);
  const [expanded, setExpanded] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  const [marketing, setMarketing] = useState(false);

  const measureChromeLeft = () => {
    setChromeLeftPx(
      mainChromeLeftPx(
        window.innerWidth,
        getSidebarGap()?.getBoundingClientRect().width ?? null,
      ),
    );
  };
  const syncSidebarGap = () => {
    const nextGap = getSidebarGap();
    if (nextGap !== sidebarGapRef.current) {
      setSidebarGap(nextGap);
      if (!nextGap) {
        setChromeLeftPx(0);
      }
    }
  };
  const chromeResetKey = `${pathname}:${String(visible)}`;
  useLayoutMutationObserver(visible ? "body" : null, syncSidebarGap, {
    init: { childList: true, subtree: true },
    immediate: true,
    resetKey: chromeResetKey,
  });
  useResizeObserver(visible ? sidebarGap : null, measureChromeLeft, {
    immediate: true,
    resetKey: chromeResetKey,
  });
  useEventListener("window", "resize", measureChromeLeft);

  useEventListener("window", OPEN_CONSENT_EVENT, () => {
    const current = readConsent();
    setAnalytics(current?.analytics ?? false);
    setMarketing(current?.marketing ?? false);
    setExpanded(true);
    setVisibleOverride(true);
  });

  // A sign-in page opened from another product names that product.
  const oauthQuery = buildSignedOAuthQueryFromSearchParams(searchParams);
  const product = authProductName(
    oauthQuery ? oauthRequestBrand(oauthQuery) : undefined,
  );

  const decide = (choice: Omit<ConsentChoice, "necessary">) => {
    const stored = writeConsent(choice);
    applyConsentMode(stored);
    setVisibleOverride(false);
    setExpanded(false);
  };

  if (!visible || NEWSLETTER_EMBED_PATH.test(pathname)) return null;

  return (
    <div
      role="dialog"
      aria-label={t("title")}
      className="fixed right-0 bottom-0 z-[100] flex justify-center p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-[left] duration-200 motion-reduce:transition-none sm:p-5"
      style={{ left: chromeLeftPx }}
    >
      <div className="app-scrollbar bg-background max-h-[calc(100dvh-1.5rem)] w-full max-w-2xl overflow-y-auto rounded-lg border p-5 shadow-lg">
        <p className="text-sm font-medium">{t("title")}</p>
        <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
          {/* Collapsed below lg: a full-width paragraph here outsized the
              sign-in form copy and became the mobile LCP element. "Manage
              preferences" shows it with each category. */}
          <span className={cn(!expanded && "hidden lg:inline")}>
            {t("body", { product })}{" "}
          </span>
          <a
            href={
              product === "CMO.XYZ"
                ? "https://www.cmo.xyz/privacy#cookies-and-similar-storage"
                : COOKIE_POLICY_URL
            }
            target="_blank"
            rel="noreferrer"
            className="text-foreground underline"
          >
            {t("policyLink")}
          </a>
          .
        </p>

        {expanded && (
          <div className="mt-4 flex flex-col gap-3">
            <Category
              title={t("necessaryTitle")}
              body={t("necessaryBody")}
              checked
              disabled
            />
            <Category
              title={t("analyticsTitle")}
              body={t("analyticsBody")}
              checked={analytics}
              onChange={setAnalytics}
            />
            <Category
              title={t("marketingTitle")}
              body={t("marketingBody", { product })}
              checked={marketing}
              onChange={setMarketing}
            />
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => decide({ analytics: true, marketing: true })}
          >
            {t("acceptAll")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => decide({ analytics: false, marketing: false })}
          >
            {t("rejectAll")}
          </Button>
          {expanded ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => decide({ analytics, marketing })}
            >
              {t("save")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground ml-auto"
              onClick={() => setExpanded(true)}
            >
              {t("manage")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Category({
  title,
  body,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  body: string;
  checked: boolean;
  disabled?: boolean;
  onChange?: (value: boolean) => void;
}) {
  return (
    <label
      className={cn(
        "grid grid-cols-[auto_1fr] items-start gap-3",
        disabled ? "cursor-default" : "cursor-pointer",
      )}
    >
      <input
        type="checkbox"
        className="mt-px"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange?.(e.target.checked)}
      />
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="text-muted-foreground mt-0.5 block text-xs leading-relaxed">
          {body}
        </span>
      </span>
    </label>
  );
}
