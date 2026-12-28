import { describe, expect, it, vi } from "vitest";
import {
  commercialCalendarId,
  commercialDefaultCaption,
  commercialDownloadFilename,
  connectedCommercialChannels,
  defaultScheduleDateTime,
  linkedPostSummary,
  localDateTimeToIso,
  parseCommercialCalendarId,
  scheduledCommercialProviders,
  weeksWithCommercials,
} from "./commercials";

describe("commercials helpers", () => {
  it("prefills the schedule form with Cuso's caption, else the pillar line", () => {
    const caption =
      "Selling your art stalls at the checkout. Open a free Studio account.";
    expect(
      commercialDefaultCaption("nmkr.io", { pillar: "Product", caption }),
    ).toBe(caption);
    expect(
      commercialDefaultCaption("nmkr.io", { pillar: "Product", caption: null }),
    ).toBe("nmkr.io: Product.");
    expect(
      commercialDefaultCaption("nmkr.io", { pillar: null, caption: "  " }),
    ).toBe("See nmkr.io in action.");
  });

  it("round-trips commercial focus ids cleanly", () => {
    const id = commercialCalendarId("job-123");
    expect(id).toBe("commercial:job-123");
    expect(parseCommercialCalendarId(id)).toBe("job-123");
    expect(parseCommercialCalendarId("e1-linkedin")).toBeNull();
    expect(parseCommercialCalendarId(null)).toBeNull();
  });

  it("adds missing commercial weeks in chronological Monday-first order", () => {
    const base = [
      {
        start: "2026-11-02",
        days: [
          "2026-11-02",
          "2026-11-03",
          "2026-11-04",
          "2026-11-05",
          "2026-11-06",
          "2026-11-07",
          "2026-11-08",
        ],
      },
    ];
    const merged = weeksWithCommercials(base, [
      { scheduledDate: "2026-11-04" },
      { scheduledDate: "2026-11-18" },
    ]);
    expect(merged.map((week) => week.start)).toEqual([
      "2026-11-02",
      "2026-11-16",
    ]);
    expect(merged[1]?.days).toContain("2026-11-18");
  });

  it("filters connected video-capable channels and tracks already-scheduled ones", () => {
    const connected = connectedCommercialChannels({
      channels: [
        {
          id: "c1",
          provider: "linkedin",
          handle: "@acme",
          displayName: "Acme",
          status: "ACTIVE",
          personalProfile: false,
        },
        {
          id: "c2",
          provider: "instagram",
          handle: "@acme",
          displayName: "Acme",
          status: "ACTIVE",
          personalProfile: false,
        },
        {
          id: "c3",
          provider: "tiktok",
          handle: "@acme",
          displayName: "Acme",
          status: "ACTIVE",
          personalProfile: false,
        },
        {
          id: "c4",
          provider: "x",
          handle: "@acme",
          displayName: "Acme",
          status: "DISCONNECTED",
          personalProfile: false,
        },
      ],
    });
    expect(connected.map((ch) => ch.key)).toEqual(["instagram", "tiktok"]);

    const scheduled = scheduledCommercialProviders({
      linkedPosts: [
        {
          id: "p1",
          provider: "instagram",
          status: "SCHEDULED",
          scheduledAt: new Date("2026-12-08T10:00:00Z"),
          publishedUrl: null,
          needsConfirmation: false,
        },
        {
          id: "p2",
          provider: "x",
          status: "FAILED",
          scheduledAt: null,
          publishedUrl: null,
          needsConfirmation: false,
        },
      ],
    });
    expect([...scheduled]).toEqual(["instagram"]);
  });

  it("converts local wall-clock date/time in an IANA zone to UTC ISO", () => {
    // Europe/Berlin in December is CET (UTC+1).
    expect(localDateTimeToIso("2026-12-15", "15:30", "Europe/Berlin")).toBe(
      "2026-12-15T14:30:00.000Z",
    );
    expect(localDateTimeToIso("bad", "15:30", "UTC")).toBeNull();

    const slot = defaultScheduleDateTime(
      "UTC",
      new Date("2026-12-15T10:15:00Z"),
    );
    expect(slot).toEqual({ date: "2026-12-15", time: "13:00" });
  });

  it("formats download filename and TikTok confirmation summary", () => {
    expect(
      commercialDownloadFilename({
        title: "Commercial: Launch speed",
        scheduledDate: "2026-12-07",
      }),
    ).toBe("commercial-2026-12-07-launch-speed.mp4");

    expect(
      linkedPostSummary(
        {
          id: "p-tt",
          provider: "tiktok",
          status: "NEEDS_APPROVAL",
          scheduledAt: null,
          publishedUrl: null,
          needsConfirmation: true,
        },
        "UTC",
      ),
    ).toBe("Needs confirmation on TikTok");
  });
});

it.each([true, false])(
  "rejects ambiguous or skipped local minutes with native Temporal %s",
  (native) => {
    if (!native) vi.stubGlobal("Temporal", undefined);
    try {
      expect(
        localDateTimeToIso("2027-03-14", "02:30", "America/New_York"),
      ).toBeNull();
      expect(
        localDateTimeToIso("2027-11-07", "01:30", "America/New_York"),
      ).toBeNull();
      expect(
        localDateTimeToIso("2027-12-01", "09:00", "Invalid/Zone"),
      ).toBeNull();
      expect(
        localDateTimeToIso("2027-07-14", "09:00", "America/New_York"),
      ).toBe("2027-07-14T13:00:00.000Z");
      expect(localDateTimeToIso("2027-07-14", "09:00", "Asia/Kathmandu")).toBe(
        "2027-07-14T03:15:00.000Z",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
