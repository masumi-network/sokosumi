import type { ErrorEvent } from "@sentry/nextjs";

import { getStackFrameFilenames } from "@/lib/sentry/stack-frame-filenames";

/**
 * Cardano browser wallets inject `cardano.bundle.js` or `injected.js` and throw
 * when their messaging bridge is unavailable (SOKOSUMI-13, SOKOSUMI-JB on
 * `/chat`).
 */
export const thirdPartyWalletIgnoreErrors: RegExp[] = [
  /Cannot read properties of undefined \(reading 'REQUEST_ID'\)/,
  /Cannot assign to read only property 'cardano'/,
  /Failed to connect to MetaMask/i,
];

export function isThirdPartyWalletError(
  message: string,
  event?: ErrorEvent,
): boolean {
  if (thirdPartyWalletIgnoreErrors.some((pattern) => pattern.test(message))) {
    return true;
  }

  if (!event) {
    return false;
  }

  return getStackFrameFilenames(event).some(
    (filename) =>
      /cardano\.bundle\.js/i.test(filename) || /injected\.js/i.test(filename),
  );
}
