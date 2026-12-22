/**
 * In-app browsers (Instagram, Facebook, LinkedIn) and embedded WebViews expose
 * partial `window.webkit` bridges that throw when scripts probe
 * `window.webkit.messageHandlers` (SOKOSUMI-Q1 on `/tasks/:taskId`).
 */
export const inAppBrowserIgnoreErrors: RegExp[] = [
  /window\.webkit\.messageHandlers/,
  /evaluating 'window\.webkit\.messageHandlers'/,
];

/**
 * Incomplete RSC/Flight or SSE streams when the user navigates away
 * (SOKOSUMI-D2, SOKOSUMI-RG). Production React Flight close() throws
 * minified error #412. Sentry's UI decodes that to "Connection closed."
 * Dev builds throw "Connection closed." directly.
 */
export const transientStreamIgnoreErrors: RegExp[] = [
  /^Connection closed\.?$/i,
  /^Minified React error #412\b/i,
  /^(?:TypeError: )?Error in input stream$/i,
];

/**
 * Safari enforces a replaceState rate limit; Next.js App Router canonical URL
 * sync can hit it under rapid navigation (SOKOSUMI-PX on `/chat`).
 */
export const browserHistoryRateLimitIgnoreErrors: RegExp[] = [
  /Attempt to use history\.replaceState\(\) more than 100 times per 10 seconds/i,
];

/**
 * Brave iOS (a Firefox-iOS fork) installs a `window.__firefox__` bridge and its
 * native handlers (reader mode, YouTube quality, ...) evaluate members on it.
 * When that evaluation races ahead of the bridge install, the probe throws
 * into the page global handler as "global code" at the page URL
 * (SOKOSUMI-S0, SOKOSUMI-RX, SOKOSUMI-RY, SOKOSUMI-RZ).
 */
export const firefoxBridgeIgnoreErrors: RegExp[] = [
  /window\.__firefox__/,
  /Can't find variable: __firefox__/,
];

/**
 * The browser's own words for a request it aborted or timed out, and for an
 * injected WebView bridge that is missing a method. Whole messages only, so an
 * error of ours that mentions one is still reported.
 */
const abortedRequestPattern =
  /^(?:AbortError: |TimeoutError: )?(?:signal is aborted without reason|signal timed out)\.?$/;
const injectedBridgePattern =
  /^(?:Error: )?Error invoking postEvent: Method not found$/;

export function isAbortedRequestOrInjectedBridgeError(
  message: string,
): boolean {
  return (
    abortedRequestPattern.test(message) || injectedBridgePattern.test(message)
  );
}

export function isInAppBrowserEnvironmentError(message: string): boolean {
  return inAppBrowserIgnoreErrors.some((pattern) => pattern.test(message));
}

export function isFirefoxBridgeError(message: string): boolean {
  return firefoxBridgeIgnoreErrors.some((pattern) => pattern.test(message));
}

export function isTransientStreamClosureError(message: string): boolean {
  return transientStreamIgnoreErrors.some((pattern) => pattern.test(message));
}

export function isBrowserHistoryRateLimitError(message: string): boolean {
  return browserHistoryRateLimitIgnoreErrors.some((pattern) =>
    pattern.test(message),
  );
}
