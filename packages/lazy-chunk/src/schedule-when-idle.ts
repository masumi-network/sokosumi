export function scheduleWhenIdle(
  callback: () => void,
  timeoutMs: number,
  fallbackDelayMs = timeoutMs,
): () => void {
  // Both read now: fake timers or a stub may swap the globals before unmount.
  const { requestIdleCallback, cancelIdleCallback } = window;
  if (
    typeof requestIdleCallback === "function" &&
    typeof cancelIdleCallback === "function"
  ) {
    const handle = requestIdleCallback.call(window, callback, {
      timeout: timeoutMs,
    });
    return () => cancelIdleCallback.call(window, handle);
  }

  const { clearTimeout } = window;
  const handle = window.setTimeout(callback, fallbackDelayMs);
  return () => clearTimeout.call(window, handle);
}
