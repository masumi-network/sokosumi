import { render, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const analyticsMount = vi.fn<(props: unknown) => void>();
const speedInsightsProps = vi.fn();

vi.mock("@vercel/analytics/next", () => ({
  Analytics: (props: unknown) => {
    analyticsMount(props);
    return null;
  },
}));
vi.mock("@vercel/speed-insights/next", () => ({
  SpeedInsights: (props: unknown) => {
    speedInsightsProps(props);
    return null;
  },
}));

import { ClientAnalytics } from "./client-analytics";

const event = {
  type: "vital" as const,
  url: "https://app.sokosumi.com/tasks/1",
};

async function renderBeforeSend() {
  render(<ClientAnalytics />);
  await waitFor(() => expect(speedInsightsProps).toHaveBeenCalled());
  return speedInsightsProps.mock.lastCall?.[0].beforeSend as (
    e: typeof event,
  ) => typeof event | null;
}

function stubVisibilityEntries(names: string[]) {
  vi.spyOn(performance, "getEntriesByType").mockImplementation((type) =>
    type === "visibility-state"
      ? names.map((name) => ({ name }) as PerformanceEntry)
      : [],
  );
}

describe("ClientAnalytics", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    analyticsMount.mockReset();
    speedInsightsProps.mockReset();
  });

  it("renders nothing during SSR and mounts Analytics and SpeedInsights on the client", async () => {
    expect(renderToString(<ClientAnalytics />)).toBe("");
    expect(analyticsMount).not.toHaveBeenCalled();
    expect(speedInsightsProps).not.toHaveBeenCalled();

    render(<ClientAnalytics />);
    await waitFor(() => {
      expect(analyticsMount).toHaveBeenCalledTimes(1);
      expect(speedInsightsProps).toHaveBeenCalledTimes(1);
    });
  });

  it("drops vitals from a page load that started in a background tab", async () => {
    stubVisibilityEntries(["hidden", "visible"]);
    const beforeSend = await renderBeforeSend();

    expect(beforeSend(event)).toBeNull();
  });

  it("keeps vitals from a page load that started visible", async () => {
    stubVisibilityEntries(["visible", "hidden"]);
    const beforeSend = await renderBeforeSend();

    expect(beforeSend(event)).toEqual(event);
  });

  it("sends no Mailbox search to Vercel", async () => {
    stubVisibilityEntries([]);
    const searched = {
      ...event,
      url: "https://app.sokosumi.com/mailboxes/mb-1?words=secret",
    };
    const clean = {
      ...event,
      url: "https://app.sokosumi.com/mailboxes/mb-1",
    };
    const speedInsights = await renderBeforeSend();
    expect(speedInsights(searched)).toEqual(clean);
    await waitFor(() => expect(analyticsMount).toHaveBeenCalled());
    const analytics = analyticsMount.mock.lastCall?.[0] as {
      beforeSend: typeof speedInsights;
    };
    expect(analytics.beforeSend(searched)).toEqual(clean);
  });

  it("keeps vitals where the browser records no visibility entries", async () => {
    stubVisibilityEntries([]);
    const beforeSend = await renderBeforeSend();

    expect(beforeSend(event)).toEqual(event);
  });
});
