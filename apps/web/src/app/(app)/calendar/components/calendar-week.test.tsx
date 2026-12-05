import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CalendarWeek } from "./calendar-week";

vi.mock("next-intl", async () => {
  const { createTestFormatter } = await import("@/test/intl-formatter");
  const formatter = createTestFormatter({ locale: "en-US" });
  return {
    useFormatter: () => formatter,
    useLocale: () => "en",
    useTranslations: () => (key: string) => key,
  };
});

describe("CalendarWeek second time zone on the server", () => {
  it("keeps the column but leaves zone text to the browser, whose zone can differ", () => {
    const html = renderToString(
      <CalendarWeek
        days={["2027-03-14"]}
        entries={[]}
        folded={[]}
        loops={new Set()}
        onCreateRange={() => {}}
        onMoveMeeting={() => {}}
        onOpenFold={() => {}}
        onSelect={() => {}}
        secondZone="Europe/London"
        selectedId={null}
        timeZone="America/Los_Angeles"
        todayKey="2027-03-14"
        viewerId={null}
      />,
    );
    expect(html).toContain('data-testid="calendar-second-zone-hours"');
    expect(html).not.toMatch(/GMT|PDT|\+7h/);
  });
});
