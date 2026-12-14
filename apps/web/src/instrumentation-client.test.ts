import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@sentry/nextjs", () => ({
  init: vi.fn(),
  replayIntegration: vi.fn(),
  captureRouterTransitionStart: vi.fn(),
}));

import * as Sentry from "@sentry/nextjs";
import { SENTRY_TUNNEL_PATH } from "@/config/sentry-tunnel";
import { listenForNavigationStart } from "@/lib/navigation/navigation-start";
import { onRouterTransitionStart } from "./instrumentation-client";

// Read at import: the test config clears mock calls before each test.
const initOptions = vi.mocked(Sentry.init).mock.calls[0]?.[0];

describe("onRouterTransitionStart", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("tells Sentry and the navigation progress bar that a navigation started", () => {
    vi.stubGlobal("window", { location: { href: "https://app.test/home" } });
    const listener = vi.fn();
    const stopListening = listenForNavigationStart(listener);

    onRouterTransitionStart("/tasks?view=board", "push");
    stopListening();

    expect(Sentry.captureRouterTransitionStart).toHaveBeenCalledWith(
      "/tasks?view=board",
      "push",
    );
    expect(listener).toHaveBeenCalledWith("/tasks", false);
  });
});

describe("Sentry init", () => {
  it("posts envelopes to the same-origin tunnel route", () => {
    expect(initOptions).toMatchObject({ tunnel: SENTRY_TUNNEL_PATH });
  });
});
