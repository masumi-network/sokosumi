import { createFormatter } from "next-intl";
import { expect, it } from "vitest";

import { createFormats } from "@/i18n/time-format";
import { mailDateLabel } from "./mail-date-label";

const NOW = new Date("2026-12-21T09:00:00Z");

it.each([
  ["today", "2026-12-21T06:05:00Z", "UTC", "06:05"],
  ["yesterday", "2026-12-20T23:30:00Z", "UTC", "Dec 20"],
  ["today for the reader", "2026-12-20T23:30:00Z", "Europe/Berlin", "00:30"],
  ["last year", "2025-12-21T09:00:00Z", "UTC", "Dec 21, 2025"],
  [
    "this year for the reader",
    "2025-12-31T23:30:00Z",
    "Europe/Berlin",
    "Jan 1",
  ],
])("names mail from %s", (_name, date, timeZone, label) => {
  const format = createFormatter({
    locale: "en",
    timeZone,
    formats: createFormats("h23"),
  });
  expect(mailDateLabel(format, new Date(date), NOW)).toBe(label);
});
