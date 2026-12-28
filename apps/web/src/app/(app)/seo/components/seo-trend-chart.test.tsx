import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import german from "../../../../../messages/de.json";
import messages from "../../../../../messages/en.json";
import { SeoTrendChart } from "./seo-trend-chart";
import { layoutUpdateTimelineChips } from "./seo-trend-legend";

describe("SEO trend chart Google updates", () => {
  it.each([true, false])(
    "uses the chart's report language for its table and dates (report=%s)",
    (report) => {
      const catalog = report ? messages : german;
      render(
        <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
          <SeoResultMessagesProvider messages={messages.App.Seo}>
            <SeoTrendChart
              report={report}
              points={[
                { date: "2026-12-03", value: 7 },
                { date: "2026-12-04", value: 8 },
              ]}
              series={{ source: "serp", key: "position" }}
              unit="position"
              label="SERP"
              formatValue={String}
              unavailable="?"
            />
          </SeoResultMessagesProvider>
        </NextIntlClientProvider>,
      );
      expect(
        screen.getByRole("columnheader", {
          name: catalog.App.Seo.overview.day,
        }),
      ).toBeInTheDocument();
      const date = new Intl.DateTimeFormat(report ? "en" : "de", {
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      }).format(new Date("2026-12-03T12:00:00Z"));
      expect(screen.getByRole("cell", { name: date })).toBeInTheDocument();
    },
  );
  it("marks a read outside the results and names it in the table", () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SeoResultMessagesProvider messages={messages.App.Seo}>
          <SeoTrendChart
            points={[
              { date: "2026-12-03", value: 7 },
              { date: "2026-12-10", value: null, outside: { top: 20 } },
              { date: "2026-12-17", value: null },
            ]}
            series={{ source: "serp", key: "position" }}
            unit="position"
            label="SERP"
            formatValue={String}
            unavailable="No read"
            outsideLabel={(top) => `Not in the top ${top}`}
            joinReads
          />
        </SeoResultMessagesProvider>
      </NextIntlClientProvider>,
    );
    expect(screen.getAllByTestId("seo-trend-outside")).toHaveLength(1);
    // The line sits where the band starts, over the mark, not through it.
    const line = screen.getByTestId("seo-trend-outside-line");
    expect(line).toHaveAttribute("y1", "85");
    expect(line).toHaveAttribute("y2", "85");
    // Chosen with the keyboard, the mark stays hollow and the readout names the read.
    const plot = screen.getByRole("group", { name: "SERP" });
    fireEvent.focus(plot);
    fireEvent.keyDown(plot, { key: "ArrowLeft" });
    expect(screen.getByRole("status")).toHaveTextContent("Not in the top 20");
    expect(screen.getAllByTestId("seo-trend-outside")).toHaveLength(1);
    expect(screen.queryAllByTestId("seo-trend-dot")).toHaveLength(1);
    expect(
      screen.getByRole("cell", { name: "Not in the top 20" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "No read" })).toBeInTheDocument();
  });
  it("says an update that has no end on the as-of day is still rolling out", () => {
    // 2026-11-08 to 2026-11-15: the November 2026 core update started on 2026-11-10, with no end on 2026-11-13.
    const points = Array.from({ length: 8 }, (_, index) => ({
      date: `2026-11-${String(8 + index).padStart(2, "0")}`,
      value: 1,
    }));
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={points}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
        />
      </NextIntlClientProvider>,
    );
    // Interactive short timeline chips are enabled by default across all charts; hovering/clicking reveals full details.
    const toggle = screen.getByTestId("seo-trend-update-toggle");
    expect(toggle).toHaveTextContent("Google ranking change");
    fireEvent.click(toggle);
    const details = screen.getByTestId("seo-trend-update-details");
    expect(details).toHaveTextContent("November 2026 core update");
    expect(details).toHaveTextContent("Since Nov 10, 2026 (ongoing)");
    expect(details).toHaveTextContent("Broad Google ranking system update.");
    expect(
      screen.getByText("Google updates known until Nov 13, 2026"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/to Nov 13/)).toBeNull();
    // An ongoing rollout must not draw a false closing boundary line at the right edge of the chart.
    expect(screen.queryByTestId("seo-trend-update-end")).toBeNull();
  });

  it("keeps both years for an update that crosses a year boundary", () => {
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2025-05-13", value: 1 },
            { date: "2026-04-27", value: 1 },
          ]}
          unit="count"
          label="Search impressions"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "impressions" }}
        />
      </NextIntlClientProvider>,
    );
    const toggles = screen.getAllByTestId("seo-trend-update-toggle");
    const anomalyToggle = toggles.find((btn) =>
      btn.textContent?.includes("Google data note"),
    );
    expect(anomalyToggle).toBeDefined();
    fireEvent.click(anomalyToggle!);
    const details = screen.getByTestId("seo-trend-update-details");
    expect(details).toHaveTextContent("Impressions logging error");
    expect(details).toHaveTextContent("May 13, 2025 to Apr 27, 2026");
  });
});

describe("SEO trend chart site events", () => {
  it("names an event after the newest reported day in words, and every day in the table", () => {
    // happy-dom lays nothing out; a marker row with no width draws no markers.
    const width = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 600, 16));
    onTestFinished(() => width.mockRestore());
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-03-01", value: 2 },
            { date: "2026-03-02", value: 3 },
          ]}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "ga4", key: "sessions" }}
          markers={[
            { date: "2026-03-02", kind: "task", label: "Shorten the title" },
            { date: "2026-03-02", kind: "audit", label: "" },
            {
              date: "2026-03-04",
              kind: "verified",
              label: "Shorten the title",
            },
          ]}
        />
      </NextIntlClientProvider>,
    );
    // Google has not reported Mar 4 yet: no icon, but the confirmation is still named.
    expect(screen.getAllByTestId("seo-trend-marker")).toHaveLength(1);
    // Mar 2 draws the Task icon, so the key names the Task and not the audit of that day.
    expect(screen.getByText("Task done")).toBeVisible();
    expect(screen.queryByText("Audit")).toBeNull();
    expect(
      screen.getByText(
        "Mar 4 (no search data yet): Fix confirmed: Shorten the title",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("row", {
        name: "Mar 2 3 Task done: Shorten the title and Audit",
      }),
    ).toBeInTheDocument();
  });

  it("renders count series as an area curve and collapses pending post-data audits into one legend chip", () => {
    const { container } = render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-12-01", value: 0 },
            { date: "2026-12-02", value: 2 },
          ]}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
          variant="area"
          groupPendingMarkers
          markers={[
            { date: "2026-12-03", kind: "audit", label: "" },
            { date: "2026-12-04", kind: "audit", label: "" },
          ]}
        />
      </NextIntlClientProvider>,
    );
    expect(container.querySelector("polygon")).not.toBeNull();
    expect(container.querySelector("polyline")).not.toBeNull();
    expect(screen.queryByTestId("seo-trend-bar")).toBeNull();
    expect(screen.getAllByTestId("seo-trend-dot")).toHaveLength(1);
    expect(
      screen.getByText(/Audit · Dec 3.*4 \(Google Search data pending\)/),
    ).toBeVisible();
    expect(screen.queryByText(/no search data yet/)).toBeNull();
  });

  it("lists non-consecutive pending post-data dates separately instead of as a continuous range", () => {
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-12-01", value: 0 },
            { date: "2026-12-02", value: 2 },
          ]}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
          variant="area"
          groupPendingMarkers
          markers={[
            { date: "2026-12-03", kind: "audit", label: "" },
            { date: "2026-12-06", kind: "audit", label: "" },
          ]}
        />
      </NextIntlClientProvider>,
    );
    expect(
      screen.getByText("Audit · Dec 3 and Dec 6 (Google Search data pending)"),
    ).toBeVisible();
    expect(screen.queryByText(/Dec 3\s*[–-]\s*6/)).toBeNull();
  });

  it("omits both visible and screen-reader updates-as-of notes when hideUpdatesAsOf is set", () => {
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-11-08", value: 1 },
            { date: "2026-11-12", value: 2 },
          ]}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
          hideUpdatesAsOf
        />
      </NextIntlClientProvider>,
    );
    expect(screen.queryByText(/Google updates known until/)).toBeNull();
    expect(screen.getByTestId("seo-trend-update-toggle")).toHaveTextContent(
      "Google ranking change",
    );
  });

  it("opens the GSC-lag explanation popover when the grouped pending audit chip is clicked", () => {
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-12-01", value: 0 },
            { date: "2026-12-02", value: 2 },
          ]}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
          variant="area"
          groupPendingMarkers
          markers={[
            { date: "2026-12-03", kind: "audit", label: "" },
            { date: "2026-12-04", kind: "audit", label: "" },
          ]}
        />
      </NextIntlClientProvider>,
    );
    const trigger = screen.getByTestId("seo-pending-audit-trigger");
    expect(
      screen.queryByText(messages.App.Seo.overview.markerPendingTitle),
    ).toBeNull();
    fireEvent.click(trigger);
    expect(
      screen.getByText(messages.App.Seo.overview.markerPendingTitle),
    ).toBeVisible();
    expect(
      screen.getByText(messages.App.Seo.overview.markerPendingHelp),
    ).toBeVisible();
    const popover = screen
      .getByText(messages.App.Seo.overview.markerPendingTitle)
      .closest("[data-slot='popover-content']");
    expect(popover).toHaveClass("max-w-[calc(100vw-2rem)]");
  });

  it("ignores a stale pinned Google update when a narrower window drops it and keeps focus preview intact across mouseLeave", () => {
    const fullWindow = [
      { date: "2026-09-20", value: 1 },
      { date: "2026-10-05", value: 2 },
      { date: "2026-11-12", value: 3 },
    ];
    const novemberOnly = [
      { date: "2026-11-08", value: 1 },
      { date: "2026-11-12", value: 3 },
    ];
    const { rerender } = render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={fullWindow}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
          interactiveUpdates
        />
      </NextIntlClientProvider>,
    );
    const toggles = screen.getAllByTestId("seo-trend-update-toggle");
    expect(toggles).toHaveLength(2);
    // Focusing toggle B then mouse-leaving toggle A must keep B highlighted
    // without bubbling focus into the chart group or triggering a day readout.
    fireEvent.focus(toggles[1]);
    fireEvent.mouseLeave(toggles[0]);
    expect(screen.getAllByTestId("seo-trend-update")[1]).toHaveAttribute(
      "data-highlighted",
      "true",
    );
    expect(screen.getByTestId("seo-trend-readout")).toBeEmptyDOMElement();
    fireEvent.blur(toggles[1]);

    // Pin the September update, then narrow the window so only November remains.
    fireEvent.click(toggles[0]);
    expect(toggles[0]).toHaveAttribute("aria-pressed", "true");
    rerender(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={novemberOnly}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
          interactiveUpdates
        />
      </NextIntlClientProvider>,
    );
    const remainingBand = screen.getByTestId("seo-trend-update");
    expect(remainingBand).not.toHaveAttribute("data-highlighted");
    expect(remainingBand).toHaveAttribute("stroke-opacity", "0");
    expect(remainingBand).toHaveAttribute("data-update-color", "chart-2");
  });

  it("assigns distinct non-overlapping colors to multiple Google updates and marks them on the timeline by default", () => {
    const points = [
      { date: "2026-09-20", value: 1 },
      { date: "2026-10-05", value: 2 },
      { date: "2026-11-12", value: 3 },
    ];
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={points}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
          interactiveUpdates
        />
      </NextIntlClientProvider>,
    );
    const updateLines = screen.getAllByTestId("seo-trend-update");
    expect(updateLines).toHaveLength(2);
    const colors = updateLines.map((node) =>
      node.getAttribute("data-update-color"),
    );
    expect(new Set(colors).size).toBe(2);
    for (const line of updateLines) {
      expect(line.tagName.toLowerCase()).toBe("line");
    }
    expect(screen.getAllByTestId("seo-trend-update-mark")).toHaveLength(2);
  });

  it("uses a square-root visual scale with clean integer rank ticks for wide inverted position series", () => {
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-10-01", value: 2 },
            { date: "2026-10-02", value: 8 },
            { date: "2026-10-03", value: 97 },
            { date: "2026-10-04", value: 5 },
          ]}
          unit="position"
          label="Average position"
          formatValue={(value) => value.toFixed(1)}
          unavailable="No data"
          series={{ source: "search_console", key: "average_position" }}
          variant="area"
        />
      </NextIntlClientProvider>,
    );
    // Clean integer rank ticks (#1, #10, #25, #50, #100) without trailing .0 decimals.
    expect(screen.getAllByText("#1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("#10").length).toBeGreaterThan(0);
    expect(screen.getAllByText("#100").length).toBeGreaterThan(0);
    expect(screen.queryByText("1.0")).toBeNull();
  });

  it("keeps wide position ticks spaced apart for upper=60, prevents tiny positive bars from crossing y=100, and shows no-data and single-day legend items", () => {
    const { container, rerender } = render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-10-01", value: 2 },
            { date: "2026-10-02", value: null },
            { date: "2026-10-03", value: 55 },
            { date: "2026-10-04", value: null },
            { date: "2026-10-05", value: 4 },
            { date: "2026-10-06", value: 6 },
          ]}
          unit="position"
          label="Average position"
          formatValue={(value) => value.toFixed(1)}
          unavailable="No data"
          series={{ source: "search_console", key: "average_position" }}
          variant="area"
        />
      </NextIntlClientProvider>,
    );
    // #50 would sit within 9% of #60 on upper=60, so it is dropped to prevent overlap.
    expect(screen.getAllByText("#1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("#60").length).toBeGreaterThan(0);
    expect(screen.queryByText("#50")).toBeNull();
    // Legend explains the measured line, lone single-day dot, and dashed no-data gap.
    expect(screen.getByText("Single day")).toBeVisible();
    expect(screen.getByText("No data (gap)")).toBeVisible();
    expect(
      container.querySelectorAll('[data-testid="seo-trend-gap"]').length,
    ).toBe(2);

    rerender(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-10-01", value: 1000 },
            { date: "2026-10-02", value: 1 },
          ]}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
        />
      </NextIntlClientProvider>,
    );
    const bars = screen.getAllByTestId("seo-trend-bar");
    for (const bar of bars) {
      const y = Number(bar.getAttribute("y"));
      const height = Number(bar.getAttribute("height"));
      expect(y + height).toBeLessThanOrEqual(100.001);
    }
  });

  it("highlights and pins a Google update band on hover and click when interactiveUpdates is enabled", () => {
    const points = Array.from({ length: 10 }, (_, index) => ({
      date: `2026-11-${String(8 + index).padStart(2, "0")}`,
      value: index % 2,
    }));
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={points}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
          interactiveUpdates
        />
      </NextIntlClientProvider>,
    );
    const toggle = screen.getByTestId("seo-trend-update-toggle");
    const band = screen.getByTestId("seo-trend-update");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).toHaveTextContent("Google ranking change");
    expect(band).not.toHaveAttribute("data-highlighted");
    expect(screen.queryByTestId("seo-trend-update-details")).toBeNull();
    expect(screen.queryByTestId("seo-trend-update-region")).toBeNull();

    // Hovering highlights the exact region and opens the details popover; leaving clears both.
    fireEvent.mouseEnter(toggle);
    expect(band).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByTestId("seo-trend-update-region")).toBeInTheDocument();
    expect(screen.getByTestId("seo-trend-update-details")).toHaveTextContent(
      "November 2026 core update",
    );
    fireEvent.mouseLeave(toggle);
    expect(band).not.toHaveAttribute("data-highlighted");
    expect(screen.queryByTestId("seo-trend-update-details")).toBeNull();
    expect(screen.queryByTestId("seo-trend-update-region")).toBeNull();

    // Clicking pins the band and details card even after pointer leaves; clicking again unpins cleanly.
    fireEvent.mouseEnter(toggle);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.mouseLeave(toggle);
    expect(band).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByTestId("seo-trend-update-details")).toBeVisible();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(band).not.toHaveAttribute("data-highlighted");
    expect(screen.queryByTestId("seo-trend-update-details")).toBeNull();

    // Hovering or clicking the baseline dot itself triggers the same highlight and details popover.
    const mark = screen.getByTestId("seo-trend-update-mark");
    fireEvent.mouseEnter(mark);
    expect(band).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByTestId("seo-trend-update-details")).toHaveTextContent(
      "November 2026 core update",
    );
    fireEvent.mouseLeave(mark);
    expect(band).not.toHaveAttribute("data-highlighted");
    expect(screen.queryByTestId("seo-trend-update-details")).toBeNull();
  });

  it("omits fake start dot and end line for updates clipped by the chart window, and aligns line-chart bounds to exact day points", () => {
    // Window Nov 28 - Dec 6: November 2026 core update started Nov 10 (before window) and is still open.
    const clippedPoints = [
      { date: "2026-11-28", value: 10 },
      { date: "2026-12-06", value: 13 },
    ];
    const { unmount } = render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={clippedPoints}
          unit="position"
          label="Position"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "position" }}
        />
      </NextIntlClientProvider>,
    );
    // Must not draw a fake start dot or visible hairline on Nov 28 when the update actually started Nov 10.
    const clippedLine = screen.getByTestId("seo-trend-update");
    expect(clippedLine.getAttribute("y1")).toBe("100");
    expect(clippedLine.getAttribute("y2")).toBe("100");
    expect(clippedLine).toHaveAttribute("stroke-opacity", "0");
    expect(screen.queryAllByTestId("seo-trend-update-mark")).toHaveLength(0);
    const toggle = screen.getByTestId("seo-trend-update-toggle");
    fireEvent.click(toggle);
    expect(screen.getByTestId("seo-trend-update-details")).toHaveTextContent(
      "Started before this chart window.",
    );
    expect(screen.queryByTestId("seo-trend-update-end")).toBeNull();
    expect(screen.queryAllByTestId("seo-trend-update-bound")).toHaveLength(0);
    unmount();

    // Line chart spanning Sep 22 - Dec 4: September spam update (Sep 24 - Oct 8) aligns to exact day points,
    // shows Sep 24 and Oct 8 on the X-axis, and hides the colliding Sep 22 static tick while hovered.
    const linePoints = Array.from({ length: 74 }, (_, index) => ({
      date: new Date(Date.UTC(2026, 8, 22 + index)).toISOString().slice(0, 10),
      value: 8,
    }));
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={linePoints}
          unit="position"
          label="Average position"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "position" }}
        />
      </NextIntlClientProvider>,
    );
    const spamToggle = screen
      .getAllByTestId("seo-trend-update-toggle")
      .find((btn) => btn.textContent?.includes("Google spam update"));
    expect(spamToggle).toBeDefined();
    const axis = screen.getByTestId("seo-trend-axis");
    expect(within(axis).getByText("Sep 22")).toBeInTheDocument();
    fireEvent.mouseEnter(spamToggle!);
    const region = screen.getByTestId("seo-trend-update-region");
    // Sep 24 is day 2 of 73 spans -> 2/73 * 100 = 2.7397%; Oct 8 is day 16 -> 16/73 * 100 = 21.9178%.
    expect(Number(region.getAttribute("x"))).toBeCloseTo((2 / 73) * 100, 2);
    expect(Number(region.getAttribute("width"))).toBeCloseTo(
      (14 / 73) * 100,
      2,
    );
    const endLine = screen.getByTestId("seo-trend-update-end");
    expect(Number(endLine.getAttribute("x1"))).toBeCloseTo((16 / 73) * 100, 2);
    const bounds = within(axis).getAllByTestId("seo-trend-update-bound");
    expect(bounds.map((node) => node.textContent)).toEqual(["Sep 24", "Oct 8"]);
    expect(within(axis).queryByText("Sep 22")).toBeNull();
    fireEvent.mouseLeave(spamToggle!);
    expect(
      within(axis).queryAllByTestId("seo-trend-update-bound"),
    ).toHaveLength(0);
    expect(within(axis).getByText("Sep 22")).toBeInTheDocument();

    // Open November core update (since Nov 10) shows only the Nov 10 start bound and keeps Sep 22 & Dec 4 visible.
    const coreToggle = screen
      .getAllByTestId("seo-trend-update-toggle")
      .find((btn) => btn.textContent?.includes("Google ranking change"));
    expect(coreToggle).toBeDefined();
    fireEvent.mouseEnter(coreToggle!);
    const coreBounds = within(axis).getAllByTestId("seo-trend-update-bound");
    expect(coreBounds.map((node) => node.textContent)).toEqual(["Nov 10"]);
    expect(within(axis).getByText("Sep 22")).toBeInTheDocument();
    expect(within(axis).getByText("Dec 4")).toBeInTheDocument();
    fireEvent.mouseLeave(coreToggle!);

    // Hovering then clicking the baseline dot pins the popover instead of dismissing it, and Escape closes it.
    const marks = screen.getAllByTestId("seo-trend-update-mark");
    fireEvent.mouseEnter(marks[0]);
    expect(screen.getByTestId("seo-trend-update-details")).toHaveTextContent(
      "September 2026 spam update",
    );
    fireEvent.pointerDown(marks[0]);
    fireEvent.mouseDown(marks[0]);
    fireEvent.click(marks[0]);
    expect(spamToggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.mouseLeave(marks[0]);
    expect(screen.getByTestId("seo-trend-update-details")).toHaveTextContent(
      "September 2026 spam update",
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(spamToggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("seo-trend-update-details")).toBeNull();
  });

  it("keeps dense area curves free of spike dots and omits area fill on inverted position charts", () => {
    const densePoints = Array.from({ length: 20 }, (_, index) => ({
      date: `2026-11-${String(1 + index).padStart(2, "0")}`,
      value: 10 + index,
    }));
    const { container, rerender } = render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={densePoints}
          unit="count"
          label="Search impressions"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "impressions" }}
          variant="area"
        />
      </NextIntlClientProvider>,
    );
    expect(container.querySelector("polygon")).not.toBeNull();
    expect(screen.queryAllByTestId("seo-trend-dot")).toHaveLength(0);

    rerender(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={densePoints}
          unit="position"
          label="Average position"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "average_position" }}
          variant="area"
        />
      </NextIntlClientProvider>,
    );
    expect(container.querySelector("polygon")).toBeNull();
    expect(container.querySelector("polyline")).not.toBeNull();
  });

  it("positions update chips inline under the timeline when room fits and falls back to wrap on collision or narrow tracks", () => {
    // Wide desktop track (796px): Sep 24 (2.7%) and Nov 10 (66.2%) fit cleanly inline under their marks.
    const wide = layoutUpdateTimelineChips(
      [
        { id: "spam", anchorPct: 2.7, label: "Google spam update" },
        { id: "core", anchorPct: 66.2, label: "Google ranking change" },
      ],
      796,
    );
    expect(wide).not.toBeNull();
    expect(wide![0].left).toBeCloseTo(21.49, 1);
    expect(wide![1].left).toBeCloseTo(526.95, 1);

    // Narrow mobile track (<320px): falls back to wrapped list.
    expect(
      layoutUpdateTimelineChips(
        [{ id: "core", anchorPct: 50, label: "Google ranking change" }],
        280,
      ),
    ).toBeNull();

    // Closely spaced updates that would overlap: falls back to wrapped list.
    expect(
      layoutUpdateTimelineChips(
        [
          { id: "a", anchorPct: 40, label: "Google spam update" },
          { id: "b", anchorPct: 45, label: "Google ranking change" },
        ],
        600,
      ),
    ).toBeNull();
  });

  it("reserves a fixed single-line readout slot so hovering never shifts the chart", () => {
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-12-01", value: 4 },
            { date: "2026-12-02", value: 9 },
          ]}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
        />
      </NextIntlClientProvider>,
    );
    const readout = screen.getByTestId("seo-trend-readout");
    expect(readout).toBeEmptyDOMElement();
    expect(readout).toHaveClass(
      "h-6",
      "truncate",
      "pb-2",
      "text-xs",
      "leading-4",
    );
    const plot = screen.getByRole("group", { name: "Search clicks" });
    fireEvent.focus(plot);
    expect(readout).toHaveTextContent("Dec 2: 9");
    fireEvent.keyDown(plot, { key: "Home" });
    expect(readout).toHaveTextContent("Dec 1: 4");
    fireEvent.keyDown(plot, { key: "End" });
    expect(readout).toHaveTextContent("Dec 2: 9");
    fireEvent.keyDown(plot, { key: "Escape" });
    expect(readout).toBeEmptyDOMElement();
  });

  it("opens a structured details popover when a fixed-issues marker is clicked and deduplicates same-check audit details", () => {
    const width = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 600, 16));
    onTestFinished(() => width.mockRestore());

    const sharedDetail = {
      summary: "Full audit",
      fixed: ["Missing meta description", "Broken canonical"],
      fixedTotal: 2,
      added: ["Slow LCP", "Missing alt text", "Thin copy", "Redirect chain"],
      addedTotal: 4,
      issueDelta: { from: 6, to: 8 },
      observationId: "obs-1",
    };

    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={[
            { date: "2026-03-01", value: 2 },
            { date: "2026-03-02", value: 5 },
            { date: "2026-03-03", value: 4 },
          ]}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "ga4", key: "sessions" }}
          markers={[
            {
              date: "2026-03-02",
              kind: "audit",
              label: "",
              detail: sharedDetail,
            },
            {
              date: "2026-03-02",
              kind: "fixed",
              label: "2 fixed",
              detail: sharedDetail,
            },
            {
              date: "2026-03-02",
              kind: "change",
              label: "Updated hero copy",
            },
          ]}
        />
      </NextIntlClientProvider>,
    );

    // Legend announces the fixed-issues icon since "fixed" outranks "audit" and "change".
    expect(screen.getByText("Issues fixed")).toBeVisible();
    const trigger = screen.getByRole("button", {
      name: "View details for Mar 2",
    });
    expect(trigger).toHaveAttribute("data-testid", "seo-trend-marker");
    expect(screen.queryByTestId("seo-trend-marker-details")).toBeNull();

    fireEvent.click(trigger);
    const popover = screen.getByTestId("seo-trend-marker-details");
    expect(popover).toBeVisible();
    expect(popover).toHaveTextContent("Mar 2, 2026");
    expect(popover).toHaveTextContent("6 → 8 open");
    expect(within(popover).getAllByText("2 issues fixed")).toHaveLength(1);
    expect(popover).toHaveTextContent("Missing meta description");
    expect(popover).toHaveTextContent("Broken canonical");
    // New issues list truncates at 3 items with a +1 more summary.
    expect(popover).toHaveTextContent("4 new issues");
    expect(popover).toHaveTextContent("Slow LCP");
    expect(popover).toHaveTextContent("Missing alt text");
    expect(popover).toHaveTextContent("Thin copy");
    expect(popover).not.toHaveTextContent("Redirect chain");
    expect(popover).toHaveTextContent("+1 more");
    expect(popover).toHaveTextContent("Page change: Updated hero copy");
  });

  it("opens a grouped details popover listing all days when close markers collapse into a count pill", () => {
    // Narrow row forces 4 consecutive days out of 20 into a single count pill.
    const width = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 80, 16));
    onTestFinished(() => width.mockRestore());

    const points = Array.from({ length: 20 }, (_, index) => ({
      date: `2026-03-${String(index + 1).padStart(2, "0")}`,
      value: index + 1,
    }));

    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={points}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "ga4", key: "sessions" }}
          markers={[
            { date: "2026-03-05", kind: "audit", label: "" },
            {
              date: "2026-03-06",
              kind: "fixed",
              label: "Broken canonical",
              detail: {
                fixed: ["Broken canonical"],
                fixedTotal: 1,
                issueDelta: { from: 3, to: 2 },
                observationId: "obs-6",
              },
            },
            { date: "2026-03-07", kind: "change", label: "Updated H1" },
            { date: "2026-03-08", kind: "task", label: "Compressed images" },
          ]}
        />
      </NextIntlClientProvider>,
    );

    const groupButton = screen.getByRole("button", {
      name: "View details for 4 events (Mar 5 – Mar 8)",
    });
    expect(groupButton).toHaveTextContent("4");
    fireEvent.click(groupButton);
    const popover = screen.getByTestId("seo-trend-marker-details");
    expect(popover).toBeVisible();
    expect(popover).toHaveTextContent("Mar 5, 2026");
    expect(popover).toHaveTextContent("Site check");
    expect(popover).toHaveTextContent("Mar 6, 2026");
    expect(popover).toHaveTextContent("3 → 2 open");
    expect(popover).toHaveTextContent("1 issue fixed");
    expect(popover).toHaveTextContent("Broken canonical");
    expect(popover).toHaveTextContent("Mar 7, 2026");
    expect(popover).toHaveTextContent("Page change: Updated H1");
    expect(popover).toHaveTextContent("Mar 8, 2026");
    expect(popover).toHaveTextContent("Task done: Compressed images");
  });

  it("layers the marker row above the Google update hit-bridge and deduplicates repeated plain site checks", () => {
    const width = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 480, 16));
    onTestFinished(() => width.mockRestore());

    const points = [
      { date: "2026-09-20", value: 1 },
      { date: "2026-10-05", value: 2 },
      { date: "2026-11-12", value: 3 },
      { date: "2026-11-21", value: 4 },
    ];
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoTrendChart
          points={points}
          unit="count"
          label="Search clicks"
          formatValue={String}
          unavailable="No data"
          series={{ source: "search_console", key: "clicks" }}
          interactiveUpdates
          markers={[
            { date: "2026-11-21", kind: "audit", label: "" },
            { date: "2026-11-21", kind: "audit", label: "" },
          ]}
        />
      </NextIntlClientProvider>,
    );

    const marker = screen.getByRole("button", {
      name: "View details for Nov 21",
    });
    expect(marker.parentElement).toHaveClass("z-10");
    fireEvent.click(marker);
    const popover = screen.getByTestId("seo-trend-marker-details");
    expect(within(popover).getAllByText("Site check")).toHaveLength(1);
  });
});
