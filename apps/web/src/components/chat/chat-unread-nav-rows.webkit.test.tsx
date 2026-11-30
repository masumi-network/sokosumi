import { readFile } from "node:fs/promises";
import path from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import { NextIntlClientProvider } from "next-intl";
import { type Browser, webkit } from "playwright";
import postcss from "postcss";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import english from "@/../messages/en.json";
import spanish from "@/../messages/es.json";
import { makeRoom } from "@/components/chat/__tests__/chat-room-fixtures";
import { SidebarProvider } from "@/components/ui/sidebar";
import { ChatUnreadNavRows } from "./chat-unread-nav-rows";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ usePathname: () => "/chat" }));
vi.mock("@/app/chat/actions", () => ({ markAllChatUnreadReadAction: vi.fn() }));

const WEB_ROOT = path.resolve(import.meta.dirname, "../../..");
const PHONE = 402;

let browser: Browser;
let css: string;

beforeAll(async () => {
  const source = path.join(WEB_ROOT, "src/app/globals.css");
  css = (
    await postcss([tailwindcss()]).process(await readFile(source, "utf8"), {
      from: source,
    })
  ).css;
  browser = await webkit.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

// Unread and waiting on the reader: the filter on shows Mark all as read,
// the filter off shows the needs-you count.
const unreadRoom = makeRoom({
  unreadCount: 2,
  channelUnreadCount: 2,
  unreadNeedsYouCount: 1,
});

/**
 * The Catch up row as the sidebar draws it: inside a `p-2` group of the
 * sidebar's width, with the Unreads chip (and, filter on with something
 * unread, Mark all as read) over its end. `viewport` below 768 is a phone,
 * where the row's controls take their larger boxes. `textScale` is the
 * reader's browser text size: a sidebar they resized keeps its width in
 * pixels, so larger text gets no more room.
 */
async function layout({
  sidebarPx,
  viewport = 1280,
  unreadOnly,
  unread,
  textScale = 1,
  messages = english,
}: {
  sidebarPx: number;
  viewport?: number;
  unreadOnly: boolean;
  unread: boolean;
  textScale?: number;
  messages?: typeof english;
}) {
  const rooms = unread ? [unreadRoom] : [];
  const markup = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SidebarProvider>
        <div className="bg-sidebar p-2" style={{ width: sidebarPx }}>
          <ChatUnreadNavRows
            rooms={rooms}
            markAllRooms={rooms}
            dismissSheetOnNavigate={false}
            unreadOnly={unreadOnly}
            onUnreadOnlyChange={() => {}}
          />
        </div>
      </SidebarProvider>
    </NextIntlClientProvider>,
  );
  const page = await browser.newPage({
    viewport: { width: viewport, height: 400 },
  });
  await page.setContent(
    `<!doctype html><html lang="en" style="font-size:${16 * textScale}px"><head><style>${css}</style></head><body>${markup}</body></html>`,
  );
  const measured = await page.evaluate((labelText) => {
    const row = document.querySelector(
      '[data-testid="chat-catch-up-row"]',
    ) as HTMLElement;
    const label = [...row.children].find(
      (child) => child.textContent === labelText,
    ) as HTMLElement;
    const controls = document.querySelector(
      '[data-slot="catch-up-end-controls"]',
    ) as HTMLElement;
    const count = row.querySelector('[data-slot="catch-up-count"]');
    const labelBox = label.getBoundingClientRect();
    // What a tap on the label's last pixel lands on: the row's link, or a
    // control whose touch target reaches over the label.
    const tapped = document.elementFromPoint(
      labelBox.right - 1,
      labelBox.top + labelBox.height / 2,
    );
    return {
      labelHeight: labelBox.height,
      labelLineHeight: Number.parseFloat(getComputedStyle(label).lineHeight),
      labelRight: labelBox.right,
      labelClipped: label.scrollWidth > label.clientWidth,
      textOverflow: getComputedStyle(label).textOverflow,
      tapOnLabelEndOpensRow: tapped?.closest("a") === row,
      countRight: count?.getBoundingClientRect().right ?? null,
      controlsLeft: controls.getBoundingClientRect().left,
      rowRight: row.getBoundingClientRect().right,
      controlsRight: controls.getBoundingClientRect().right,
    };
  }, messages.App.Channels.Signals.catchUp);
  await page.close();
  return measured;
}

describe("Catch up row", () => {
  it.each([
    // Desktop: the resizable sidebar's minimum and default widths.
    { sidebarPx: 192, unreadOnly: true, unread: false, fits: true },
    { sidebarPx: 192, unreadOnly: true, unread: true, fits: false },
    { sidebarPx: 224, unreadOnly: true, unread: true, fits: true },
    { sidebarPx: 224, unreadOnly: true, unread: false, fits: true },
    { sidebarPx: 224, unreadOnly: false, unread: true, fits: false },
    { sidebarPx: 224, unreadOnly: false, unread: false, fits: true },
    // Phone: the sidebar sheet, with the larger touch boxes.
    {
      sidebarPx: 288,
      viewport: PHONE,
      unreadOnly: true,
      unread: true,
      fits: true,
    },
    {
      sidebarPx: 288,
      viewport: PHONE,
      unreadOnly: false,
      unread: true,
      fits: true,
    },
  ])(
    "keeps Catch up on one line, clear of its controls, at %o",
    async ({ fits, ...state }) => {
      const row = await layout(state);

      expect(row.labelHeight).toBeLessThanOrEqual(row.labelLineHeight);
      expect(row.textOverflow).toBe("ellipsis");
      expect(row.labelRight).toBeLessThanOrEqual(row.controlsLeft);
      expect(row.controlsRight).toBeLessThanOrEqual(row.rowRight);
      expect(row.tapOnLabelEndOpensRow).toBe(true);
      // The count shows only with the filter off and something unread.
      expect(row.countRight !== null).toBe(!state.unreadOnly && state.unread);
      if (row.countRight !== null) {
        expect(row.countRight).toBeLessThanOrEqual(row.controlsLeft);
      }
      if (fits) {
        expect(row.labelClipped).toBe(false);
      }
    },
  );

  // The label's box runs to 4px short of the chip at any sidebar width: the
  // room held for the chip is exactly the chip's.
  it.each([192, 224, 288, 320])(
    "gives the label the row up to the chip at %ipx",
    async (sidebarPx) => {
      const row = await layout({ sidebarPx, unreadOnly: true, unread: false });

      expect(row.controlsLeft - row.labelRight).toBe(4);
      expect(row.labelHeight).toBeLessThanOrEqual(row.labelLineHeight);
    },
  );

  // A phone's controls take touch targets 8px past their boxes, so the
  // label stops 8px short there: a tap on its end opens Catch up.
  it("keeps the label clear of the controls' touch targets on a phone", async () => {
    const row = await layout({
      sidebarPx: 288,
      viewport: PHONE,
      unreadOnly: true,
      unread: false,
    });

    expect(row.controlsLeft - row.labelRight).toBe(8);
  });

  // The sidebar at its narrowest with larger text: little room is left, and
  // the label gives way on one line.
  it("keeps Catch up on one line when the row is squeezed", async () => {
    const row = await layout({
      sidebarPx: 192,
      textScale: 1.125,
      unreadOnly: true,
      unread: true,
    });

    expect(row.labelHeight).toBeLessThanOrEqual(row.labelLineHeight);
    expect(row.textOverflow).toBe("ellipsis");
    expect(row.labelRight).toBeLessThanOrEqual(row.controlsLeft);
  });

  // "Ponerse al día" beside "No leídos" and Mark all does not fit the
  // narrowest sidebar: the label gives way with an ellipsis, not a new line.
  it("truncates a long translated label rather than wrapping it", async () => {
    const row = await layout({
      sidebarPx: 192,
      unreadOnly: true,
      unread: true,
      messages: spanish as typeof english,
    });

    expect(row.labelHeight).toBeLessThanOrEqual(row.labelLineHeight);
    expect(row.labelClipped).toBe(true);
    expect(row.textOverflow).toBe("ellipsis");
    expect(row.labelRight).toBeLessThanOrEqual(row.controlsLeft);
  });
});
