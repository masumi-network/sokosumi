import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CHAT_MESSAGE_LIST_CONTENT_CLASS,
  CHAT_MESSAGE_LIST_SCROLLER_CLASS,
} from "../../chat-message-list-scroller";
import { ROOM_MESSAGE_LIST_CONTENT_CLASSNAME } from "../room-message-list-skeleton";
import { ROOM_SHELL_SCROLLER_CLASSNAME } from "../room-shell-layout";

/**
 * Regression: SOK-778 progressive shell put `flex flex-col` on the message
 * scroller while content used `min-h-full` + pixel minHeight for justify-end.
 * A flex column shrinks that child to the scroller's height, which clamps
 * scrollHeight to clientHeight — tall rooms cannot scroll up to older
 * messages.
 *
 * A normal flex column must not shrink the transcript to the viewport.
 */
describe("room shell scroller overflow contract", () => {
  it("uses normal-direction scrolling", () => {
    expect(ROOM_SHELL_SCROLLER_CLASSNAME).toBe(
      CHAT_MESSAGE_LIST_SCROLLER_CLASS,
    );
    const classes = ROOM_SHELL_SCROLLER_CLASSNAME.split(/\s+/);
    expect(classes).toContain("overflow-y-auto");
    expect(classes).toContain("min-h-0");
    expect(classes).toContain("flex-1");
    expect(classes).toContain("flex");
    expect(classes).toContain("flex-col");
    expect(classes).not.toContain("flex-col-reverse");
    expect(classes).toContain("[overflow-anchor:none]");
  });

  it("content refuses to shrink to the scroller's height, in the room and the thread", () => {
    // The thread panel builds its content class from the same base.
    expect(CHAT_MESSAGE_LIST_CONTENT_CLASS.split(/\s+/)).toContain("shrink-0");
    expect(ROOM_MESSAGE_LIST_CONTENT_CLASSNAME.split(/\s+/)).toContain(
      "shrink-0",
    );
    const threadPanel = readFileSync(
      join(import.meta.dirname, "../thread-panel.tsx"),
      "utf8",
    );
    expect(threadPanel).toContain("CHAT_MESSAGE_LIST_CONTENT_CLASS,");
  });

  // The behaviour is `transcript-viewport.browser.test.ts`; this holds the
  // class in the run every push gets.
  it("content clips what hangs past it, so the scroller's scrollHeight is the list", () => {
    expect(CHAT_MESSAGE_LIST_CONTENT_CLASS.split(/\s+/)).toContain(
      "overflow-y-clip",
    );
    expect(ROOM_MESSAGE_LIST_CONTENT_CLASSNAME.split(/\s+/)).toContain(
      "overflow-y-clip",
    );
  });

  it("content still uses min-h-full for short-transcript justify-end", () => {
    expect(ROOM_MESSAGE_LIST_CONTENT_CLASSNAME).toContain("min-h-full");
    expect(ROOM_MESSAGE_LIST_CONTENT_CLASSNAME).toContain("justify-end");
    expect(ROOM_MESSAGE_LIST_CONTENT_CLASSNAME).toContain("flex-col");
  });
});
