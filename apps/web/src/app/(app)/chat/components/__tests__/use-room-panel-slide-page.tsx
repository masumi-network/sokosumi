/**
 * The page `use-room-panel-slide.browser.test.ts` opens: an open room shell
 * filling the viewport (no app sidebar), so the room pane is the viewport
 * width. A docked side panel of any width opens and closes through
 * `window.setPanel`; `window.setHeader` mounts the header late, as the mobile
 * header does when it moves back in on a resize to desktop;
 * `window.setOverlay` reshapes `wrapColumn` the way the file drop zone does,
 * which remounts the column body; `window.rerender` renders the shell again, as
 * a realtime event or stream chunk does.
 */
import { type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import {
  ROOM_SHELL_COLUMN_CLASSNAME,
  RoomShellLayout,
} from "@/app/chat/components/room-shell-layout";
import { ROOM_HEADER_ACTIONS_SLOT } from "@/app/chat/components/use-room-panel-slide";

/** Where a column sits in the room pane, and its running slide. */
export interface ColumnBox {
  left: number;
  width: number;
  /** First keyframe of the running slide, or null when none runs. */
  slideFrom: string | null;
}

declare global {
  interface Window {
    /** Dock a side panel `width` px wide, or close it with null. */
    setPanel: (width: number | null) => Promise<void>;
    /** Show or drop the desktop header. */
    setHeader: (shown: boolean) => Promise<void>;
    /** Render the shell again with the same state. */
    rerender: () => void;
    /** Add or drop a second child beside the column body, as the drop zone does. */
    setOverlay: (shown: boolean) => Promise<void>;
    /** The header and its actions, the transcript and composer columns, and the column's max width. */
    columns: () => {
      header: ColumnBox;
      actions: ColumnBox;
      list: ColumnBox;
      composer: ColumnBox;
      maxWidth: number;
    };
    /** The side panel's slot, or null once it has unmounted. */
    panelSlot: () => ColumnBox | null;
    /** The composer column node, to tell a remount from an update. */
    composerNode: () => Element | null;
  }
}

let showPanel: (width: number | null) => void = () => {};
let showOverlay: (shown: boolean) => void = () => {};
let showHeader: (shown: boolean) => void = () => {};
let renderAgain: () => void = () => {};

function App({ headerAtMount }: { headerAtMount: boolean }) {
  const [panel, setPanel] = useState<number | null>(null);
  const [overlay, setOverlay] = useState(false);
  const [header, setHeader] = useState(headerAtMount);
  const [, setRenders] = useState(0);
  showPanel = setPanel;
  showOverlay = setOverlay;
  showHeader = setHeader;
  renderAgain = () => setRenders((renders) => renders + 1);
  return (
    <RoomShellLayout
      rootClassName="flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden"
      desktopHeader={
        header ? (
          <>
            <span>Room</span>
            <span data-slot={ROOM_HEADER_ACTIONS_SLOT}>actions</span>
          </>
        ) : null
      }
      listContent={<p>Short transcript, so the scroller shows no scrollbar.</p>}
      composer={
        <div data-testid="composer" className="h-24 border-t">
          composer
        </div>
      }
      // One child, then two: React remounts the body, as `RoomFileDropZone`
      // does when a room turns writable.
      wrapColumn={(body: ReactNode) =>
        overlay ? (
          <div className={ROOM_SHELL_COLUMN_CLASSNAME}>
            {body}
            <span hidden />
          </div>
        ) : (
          <div className={ROOM_SHELL_COLUMN_CLASSNAME}>{body}</div>
        )
      }
      mainEnd={
        panel === null ? null : (
          <aside className="shrink-0 border-l" style={{ width: panel }}>
            panel
          </aside>
        )
      }
    />
  );
}

function box(node: Element | null | undefined): ColumnBox {
  if (!(node instanceof HTMLElement)) throw new Error("Missing column");
  // offsetLeft is from the room pane (the positioned box around the column), without the slide.
  const slide = node.getAnimations()[0];
  const first =
    slide?.effect instanceof KeyframeEffect
      ? slide.effect.getKeyframes()[0]
      : undefined;
  return {
    left: node.offsetLeft,
    width: node.offsetWidth,
    slideFrom: typeof first?.transform === "string" ? first.transform : null,
  };
}

const twoFrames = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

export function renderRoomPanelSlidePage({
  headerAtMount = true,
  afterPanelChange = twoFrames,
}: {
  headerAtMount?: boolean;
  afterPanelChange?: () => Promise<void>;
} = {}) {
  const host = document.getElementById("fixture");
  if (!host) throw new Error("Missing fixture host");
  window.setPanel = async (width) => {
    flushSync(() => showPanel(width));
    // The slide starts from the ResizeObserver, after the next layout.
    await afterPanelChange();
  };
  window.setHeader = async (shown) => {
    flushSync(() => showHeader(shown));
    await twoFrames();
  };
  window.rerender = () => flushSync(() => renderAgain());
  window.setOverlay = async (shown) => {
    flushSync(() => showOverlay(shown));
    await twoFrames();
  };
  window.panelSlot = () => {
    const panel = document.querySelector("aside");
    return panel ? box(panel.parentElement) : null;
  };
  window.composerNode = () =>
    document.querySelector('[data-testid="composer"]')?.parentElement ?? null;
  window.columns = () => {
    const list = document.querySelector("[data-chat-message-list]");
    return {
      header: box(document.querySelector("header")),
      actions: box(
        document.querySelector(`[data-slot="${ROOM_HEADER_ACTIONS_SLOT}"]`),
      ),
      list: box(list),
      composer: box(window.composerNode()),
      // 56rem in px: WebKit's root tracks Dynamic Type, so not always 896.
      maxWidth: list ? Number.parseFloat(getComputedStyle(list).maxWidth) : 0,
    };
  };
  const root = createRoot(host);
  root.render(<App headerAtMount={headerAtMount} />);
  return root;
}
