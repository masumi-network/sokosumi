import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");
/**
 * Where Core may read calendar events from the provider. Everything else,
 * Soko Bot reads included, reads through `connectedCalendarEvents`: the
 * stored copy while current, the provider otherwise (ADR 0096).
 */
const ALLOWED = new Set([
  "services/soko-bot-integrations.service.ts",
  "services/connected-calendar-events.ts",
  // These need what the stored copy does not keep (ADR 0096): meeting prep
  // and contact capture the raw invite (responses, recurrence); the calendar
  // tool `organizer` for contact references and `attendeesIncomplete`; the
  // team stand-up `organizer` for its sensitive-meeting filter.
  "services/soko-bot-meeting-calendar.service.ts",
  "services/contact-capture.service.ts",
  "services/soko-bot-runtime/calendar.ts",
  "lib/team-standup/work-context.ts",
]);
const PROVIDER_READ =
  /\b(fetchCalendarEvents|fetchCalendarPage|readCalendarPages)\b/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });
}

describe("connected calendar reads", () => {
  it("reads calendar events from the provider only through connectedCalendarEvents", () => {
    const direct = sourceFiles(SRC).flatMap((path) => {
      const file = relative(SRC, path);
      if (ALLOWED.has(file) || file.startsWith("test/")) return [];
      return readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          PROVIDER_READ.test(line) ? [`${file}:${index + 1}`] : [],
        );
    });
    expect(direct).toEqual([]);
  });
});
