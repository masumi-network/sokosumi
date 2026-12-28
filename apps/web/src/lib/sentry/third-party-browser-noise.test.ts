import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";

import { beforeSendServerEvent } from "./expected-request-errors";
import { beforeSendClientEvent } from "./third-party-fetch-errors";

function eventFor(value: string): ErrorEvent {
  return { type: undefined, exception: { values: [{ value }] } };
}

describe("browser noise", () => {
  const noise = [
    "signal is aborted without reason",
    "AbortError: signal is aborted without reason",
    "signal timed out",
    "TimeoutError: signal timed out",
    "Failed to fetch",
    "TypeError: Failed to fetch (www.google.com)",
    "Error invoking postEvent: Method not found",
  ];

  it.each(noise)("drops %s in the browser", (message) => {
    expect(beforeSendClientEvent(eventFor(message), {})).toBeNull();
  });

  it.each(noise.filter((message) => message !== "Failed to fetch"))(
    "keeps %s on the server",
    (message) => {
      expect(beforeSendServerEvent(eventFor(message), {})).not.toBeNull();
    },
  );

  it.each([
    "Export signal timed out",
    "The upload signal is aborted without reason given",
    "Failed to fetch (app.sokosumi.com)",
    "Failed to fetch (www.google.com.evil.test)",
    "Failed to fetch notifications",
    "Error invoking postEvent: Permission denied",
    "Method not found",
  ])("keeps %s in the browser", (message) => {
    expect(beforeSendClientEvent(eventFor(message), {})).not.toBeNull();
  });
});
