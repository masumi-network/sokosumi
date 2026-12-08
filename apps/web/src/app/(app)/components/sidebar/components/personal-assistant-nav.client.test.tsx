import { render as renderUi, screen, waitFor } from "@testing-library/react";
import {
  Activity,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { pathnameRef, relativeTime, dateTime } = vi.hoisted(() => ({
  pathnameRef: { current: "/" },
  relativeTime: vi.fn(() => "2h ago"),
  dateTime: vi.fn(() => "10:00 AM"),
}));

// Values show up in the text, so a test can tell "Active {time}" got its time.
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}(${Object.values(values).join(",")})` : key,
  useFormatter: () => ({ relativeTime, dateTime }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameRef.current,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

// Radix `Slot` hands the button's props to its immediate child, which is this
// one, so a mock that drops them would take the row's whole class list with it.
vi.mock("@/components/ui/sheet", () => ({
  SheetClose: ({
    children,
    asChild: _asChild,
    ...props
  }: {
    children: ReactNode;
    asChild?: boolean;
  }) =>
    isValidElement(children) ? cloneElement(children, props) : <>{children}</>,
}));

// The real failed-bot store, so the row and the chat list are checked
// against each other; only the Instant `/chat` flag is stubbed.
vi.mock(
  "@/components/chat/personal-assistant-chrome-store",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/chat/personal-assistant-chrome-store")
    >()),
    publishPersonalAssistantChromeVisible: vi.fn(),
  }),
);

vi.mock("@/components/aurora-orb", () => ({
  AuroraOrb: ({ className }: { className?: string }) => (
    <span data-testid="aurora-orb" className={className} />
  ),
}));

import { type ChatRoom, SokoBotStatus } from "@sokosumi/core-client";
import { DirectRoomAvatarStack } from "@/components/chat/direct-room-avatar-stack";
import { LastActive } from "@/components/soko-bot/soko-bot-status-line";
import { SidebarProvider } from "@/components/ui/sidebar";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { TestQueryProvider } from "@/test/query-provider";
import PersonalAssistantNav, {
  type SidebarSokoBotLive,
} from "./personal-assistant-nav.client";
import { AGENTS_ROUTE, sidebarSection } from "./sidebar-sections";

// The component reads through React Query, as under `(app)/layout.tsx`.
const render = (ui: ReactElement) =>
  renderUi(ui, { wrapper: TestQueryProvider });

const bot: SidebarSokoBotLive = {
  id: "bot-1",
  imageUrl: "https://example.com/1.png",
  seed: "a",
  name: "Mo",
  status: SokoBotStatus.IDLE,
  lastActivityAt: null,
};

function tokens(className: string): string[] {
  return className.split(/\s+/).filter(Boolean);
}

function renderNav(props: Parameters<typeof PersonalAssistantNav>[0] = {}) {
  return render(
    <SidebarProvider defaultOpen>
      <PersonalAssistantNav {...props} />
    </SidebarProvider>,
  );
}

/**
 * Soko Bots is an ordinary Sidebar row (GLOSSARY.md), not the 48px bordered
 * card it used to be: it takes the row primitive's height and the shared slot.
 */
describe("PersonalAssistantNav as an ordinary Sidebar row", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameRef.current = "/";
  });

  it("takes the row primitive's height rather than a card's", () => {
    renderNav();
    const button = screen.getByRole("link", { name: "sokoBot" });

    expect(tokens(button?.className ?? "")).toEqual(
      expect.arrayContaining(["h-11", "md:h-7"]),
    );
    // The card that is gone: its own border and radius.
    expect(tokens(button?.className ?? "")).not.toContain("border");
    expect(tokens(button?.className ?? "")).not.toContain("rounded-lg");
  });

  it("shows one 20px face in the shared slot", () => {
    const { container } = renderNav({ bot });
    const slot = container.querySelector('[data-slot="sidebar-row-slot"]');
    const face = slot?.querySelector("img");

    expect(slot).not.toBeNull();
    expect(tokens(slot?.className ?? "")).toContain("min-w-6");
    expect(face).not.toBeNull();
    expect(tokens(face?.className ?? "")).toContain("size-5");
  });

  it("falls back to the bot icon in the same slot when there is no bot", () => {
    const { container } = renderNav();
    const slot = container.querySelector('[data-slot="sidebar-row-slot"]');

    expect(slot).not.toBeNull();
    expect(slot?.querySelector("img")).toBeNull();
    expect(slot?.querySelector("svg")).not.toBeNull();
  });

  it("links the named row directly to Agents for the team's bots", () => {
    renderNav();
    expect(screen.getByRole("link", { name: "sokoBot" })).toHaveAttribute(
      "href",
      AGENTS_ROUTE,
    );
  });

  // Under Direct messages the chat list's own group already pads the rows;
  // a second group put this row 8px in from the Direct rows above it.
  it("adds no group padding of its own when nested in the chat list", () => {
    const { container } = renderNav({ bot, nested: true });

    expect(container.querySelector('[data-slot="sidebar-group"]')).toBeNull();
    expect(container.querySelector('[data-slot="sidebar-row-slot"]')).not.toBe(
      null,
    );
  });

  it("keeps its group where it stands alone", () => {
    const { container } = renderNav({ bot });

    expect(
      container.querySelector('[data-slot="sidebar-group"]'),
    ).not.toBeNull();
  });
});

describe("PersonalAssistantNav static entry current destination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameRef.current = "/";
  });

  function link() {
    return screen.getByRole("link", { name: "sokoBot" });
  }

  it("marks the row when the reader is on Agents", () => {
    pathnameRef.current = AGENTS_ROUTE;
    renderNav();
    expect(link()).toHaveAttribute("aria-current", "page");
  });

  it("marks the row from a personal-assistant page too", () => {
    pathnameRef.current = `${SOKO_BOT_ROUTE}/bot-1`;
    renderNav();
    expect(link()).toHaveAttribute("aria-current", "page");
  });

  it("leaves a shared bot's console inactive here and assigns it to Agents, beside the Marketplace", () => {
    pathnameRef.current = "/soko-bots/bot-1";
    renderNav();
    expect(link()).not.toHaveAttribute("aria-current");
    expect(sidebarSection("/soko-bots/bot-1")).toBe("work");
    expect(sidebarSection(AGENTS_ROUTE)).toBe("work");
    expect(sidebarSection(SOKO_BOT_ROUTE)).toBe("work");
  });

  it("marks nothing on a route it does not own", () => {
    renderNav();
    expect(link()).not.toHaveAttribute("aria-current");
  });
});

/**
 * With the team's bot data the entry is a live two-line row: the bot's face
 * with a status dot, its name, and a line saying what it is doing.
 */
describe("PersonalAssistantNav live Soko Bot row", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameRef.current = "/";
  });

  function row(name: RegExp = /Mo/) {
    return screen.getByRole("link", { name });
  }

  it("names the row after the bot", () => {
    renderNav({ bot });
    expect(row()).toHaveTextContent("Mo");
  });

  it("falls back to Soko Bot when the bot has no name", () => {
    renderNav({ bot: { ...bot, name: null } });
    expect(row(/fallbackName/)).toBeInTheDocument();
  });

  it("says a running bot is working now, with a pulsing ring", () => {
    renderNav({ bot: { ...bot, status: SokoBotStatus.RUNNING } });
    expect(row()).toHaveAccessibleName(/workingNow/);
    expect(screen.getByTestId("soko-bot-pulse")).toBeInTheDocument();
  });

  it("holds the pulse still under reduced motion", () => {
    renderNav({ bot: { ...bot, status: SokoBotStatus.RUNNING } });
    const tokens = screen.getByTestId("soko-bot-pulse").className.split(/\s+/);
    // Animated only with motion allowed; no unconditional animation.
    expect(tokens).toContain("motion-safe:animate-ping");
    expect(tokens).not.toContain("animate-ping");
  });

  it.each([
    // "Paused" is the status badge's own word, so it is the badge's string.
    [SokoBotStatus.PAUSED, /PAUSED/],
    // The badge's own word, so the row, the bot's page and its Direct agree.
    [SokoBotStatus.ERROR, /ERROR/],
    [SokoBotStatus.IDLE, /ready/],
  ])("gives a %s bot its status line and no pulse", (status, line) => {
    renderNav({ bot: { ...bot, status } });
    expect(row()).toHaveAccessibleName(line);
    expect(screen.queryByTestId("soko-bot-pulse")).toBeNull();
  });

  // The tones the Soko Bot status badge paints, so a bot reads the same in
  // the sidebar as on its console: paused waits on someone (warning), not
  // muted. An idle bot's words stay muted, but its dot is presence green: a
  // bot is always online (ADR-0003), and a grey dot beside "Active just now"
  // read as away.
  it.each([
    [SokoBotStatus.RUNNING, "status-working", "foreground"],
    [SokoBotStatus.PAUSED, "semantic-warning", "foreground"],
    [SokoBotStatus.ERROR, "semantic-destructive", "foreground"],
    [SokoBotStatus.IDLE, "semantic-success", "muted-foreground"],
  ])("paints a %s bot's dot in its tone", (status, hue, text) => {
    const { container } = renderNav({ bot: { ...bot, status } });

    expect(
      container.querySelector('[data-slot="soko-bot-status-dot"]'),
    ).toHaveClass(`bg-${hue}`);
    expect(
      container.querySelector('[data-slot="soko-bot-status-line"]')?.className,
    ).toMatch(new RegExp(`(^|\\s)text-${text}(\\s|$)`));
  });

  it("says when an idle bot was last active, in the reader's locale", () => {
    const lastActivityAt = new Date("2026-10-27T10:00:00Z");
    renderNav({ bot: { ...bot, lastActivityAt } });

    expect(row()).toHaveAccessibleName(/activeAgo\(2h ago\)/);
    expect(relativeTime).toHaveBeenCalledWith(lastActivityAt, {
      // The clock Home's rows count from, not one of its own.
      now: expect.any(Number),
      style: "narrow",
    });
  });

  // The server's clock and the browser's differ by the time the page takes to
  // load, so "Active 27s ago" from the server hydrated as "Active 18s ago"
  // (React #418). The server sends the clock time alone, short enough for
  // the row; the browser counts.
  it("sends the time of day from the server, never a clock-relative one", () => {
    const lastActivityAt = new Date("2026-10-27T10:00:00Z");

    const html = renderToString(<LastActive at={lastActivityAt} />);

    expect(html).toContain("activeAgo(10:00 AM)");
    expect(html).not.toContain("2h ago");
    expect(relativeTime).not.toHaveBeenCalled();
    expect(dateTime).toHaveBeenCalledWith(lastActivityAt, "time");
  });

  it("opens your own bot", () => {
    renderNav({ bot });
    expect(row()).toHaveAttribute("href", SOKO_BOT_ROUTE);
  });

  it("marks the row while its bot is open", () => {
    pathnameRef.current = SOKO_BOT_ROUTE;
    renderNav({ bot });
    expect(row()).toHaveAttribute("aria-current", "page");
  });

  it("marks only the team link on Agents", () => {
    pathnameRef.current = AGENTS_ROUTE;
    renderNav({ bot });
    expect(row()).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "team" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("opens Agents from the team people icon", () => {
    renderNav({ bot });
    expect(screen.getByRole("link", { name: "team" })).toHaveAttribute(
      "href",
      AGENTS_ROUTE,
    );
  });

  it("covers both lines with one pressable row", () => {
    renderNav({ bot });
    const tokens = row().className.split(/\s+/);
    expect(row()).toHaveAttribute("data-slot", "sidebar-menu-button");
    // It releases the height and keeps the primitive's floor; it names no
    // row height of its own.
    expect(tokens).toEqual(
      expect.arrayContaining(["h-auto", "md:h-auto", "min-h-11", "md:min-h-7"]),
    );
    expect(tokens).not.toContain("md:min-h-8");
  });
});

describe("PersonalAssistantNav live status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pathnameRef.current = "/";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function answer(activity: Record<string, unknown>) {
    return vi.fn(async () => ({
      ok: true,
      json: async () => ({ activity }),
    }));
  }

  it("says the bot is working now once it starts, without a reload", async () => {
    vi.stubGlobal("fetch", answer({ status: SokoBotStatus.RUNNING }));
    renderNav({ bot });

    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Mo/ })).toHaveAccessibleName(
        /workingNow/,
      ),
    );
    expect(screen.getByTestId("soko-bot-pulse")).toBeInTheDocument();
    // The face stays the bot's one picture whatever it is doing.
    expect(document.querySelector("video")).toBeNull();
  });

  it("counts 'Active … ago' from the latest activity, without a reload", async () => {
    const latest = new Date("2026-10-27T11:55:00.000Z");
    vi.stubGlobal(
      "fetch",
      answer({
        status: SokoBotStatus.IDLE,
        lastActivityAt: latest.toISOString(),
      }),
    );
    renderNav({
      bot: { ...bot, lastActivityAt: new Date("2026-10-27T05:00:00.000Z") },
    });

    await waitFor(() =>
      expect(relativeTime).toHaveBeenLastCalledWith(latest, expect.anything()),
    );
  });

  function makeDirectRoomWithBot(botId: string): ChatRoom {
    return {
      id: "dm-1",
      kind: "direct",
      isSelfDirect: false,
      isGroupDirect: false,
      isReadOnly: false,
      userMembers: [
        {
          id: "me",
          name: "Me",
          email: "me@example.com",
          image: null,
          presence: "online",
        },
      ],
      coworkerMembers: [],
      formerUserMembers: [],
      sokoBotMembers: [
        {
          id: botId,
          name: "Mo",
          caption: null,
          image: null,
          avatarSeed: null,
          ownerUserId: "me",
          scope: "personal",
          sharedRoomId: null,
          presence: "offline",
        },
      ],
    } as unknown as ChatRoom;
  }

  /** Your Direct with the bot, as the chat list draws it. */
  function renderNavWithDirect(rendered: SidebarSokoBotLive) {
    return render(
      <SidebarProvider defaultOpen>
        <PersonalAssistantNav bot={rendered} />
        <DirectRoomAvatarStack
          room={makeDirectRoomWithBot(rendered.id)}
          currentUserId="me"
        />
      </SidebarProvider>,
    );
  }

  it("agrees with the chat list from the server's status when polling fails, then on recovery", async () => {
    let recovered = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (!recovered) throw new Error("offline");
        return {
          ok: true,
          json: async () => ({ activity: { status: SokoBotStatus.IDLE } }),
        };
      }),
    );
    renderNavWithDirect({ ...bot, status: SokoBotStatus.ERROR });
    const direct = screen.getByTestId(`dm-sidebar-avatar-${bot.id}`);

    const directDot = () => screen.getByTestId("dm-sidebar-bot-status");
    await waitFor(() =>
      expect(directDot()).toHaveClass("bg-semantic-destructive"),
    );
    expect(screen.getByRole("link", { name: /Mo/ })).toHaveAccessibleName(
      /ERROR/,
    );
    expect(direct).not.toHaveTextContent("online");

    recovered = true;
    const row = screen.getByRole("link", { name: /Mo/ });
    // Observe mutations so a passive-effect lag between the sidebar row and
    // the Direct avatar fails deterministically instead of racing `waitFor`.
    const directTextsWhenReady: string[] = [];
    const observer = new MutationObserver(() => {
      if (/ready/.test(row.textContent ?? "")) {
        directTextsWhenReady.push(directDot().className);
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    try {
      // Bubbles to window, as in browsers; React Query listens there.
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      await waitFor(() => expect(row).toHaveAccessibleName(/ready/));
    } finally {
      observer.disconnect();
    }
    expect(directTextsWhenReady.length).toBeGreaterThan(0);
    expect(directTextsWhenReady).not.toContainEqual(
      expect.stringContaining("bg-semantic-destructive"),
    );
    // The row's tone, from the row's poll.
    expect(directDot()).toHaveClass("bg-semantic-success");
  });

  it("gives the chat list's Direct the same dot and words as the row", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false })),
    );
    renderNavWithDirect({
      ...bot,
      lastActivityAt: new Date("2026-10-27T08:00:00.000Z"),
    });
    const direct = screen.getByTestId(`dm-sidebar-avatar-${bot.id}`);
    const rowDot = document.querySelector('[data-slot="soko-bot-status-dot"]');
    const directDot = screen.getByTestId("dm-sidebar-bot-status");
    const [rowWords, ...otherWords] = document.querySelectorAll(
      '[data-slot="soko-bot-status-line"]',
    );

    await waitFor(() =>
      expect(rowWords).toHaveTextContent("activeAgo(2h ago)"),
    );
    // The face says nothing: the row says the words once, after the name.
    expect(otherWords).toHaveLength(0);
    expect(direct).not.toHaveTextContent("activeAgo");
    // Same tone as the row's dot.
    const tone = (el: Element | null) =>
      tokens(el?.className ?? "").filter((token) => token.startsWith("bg-"));
    expect(tone(directDot)).toEqual(tone(rowDot));
  });

  it("keeps the chat list in ERROR when one of two live rows hides in Activity or unmounts", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false })),
    );
    const failedBot: SidebarSokoBotLive = {
      ...bot,
      status: SokoBotStatus.ERROR,
    };
    const room = makeDirectRoomWithBot(failedBot.id);

    function Harness({
      showFirst,
      showSecond,
      secondMode,
    }: {
      showFirst: boolean;
      showSecond: boolean;
      secondMode: "visible" | "hidden";
    }) {
      return (
        <SidebarProvider defaultOpen>
          {showFirst ? <PersonalAssistantNav bot={failedBot} /> : null}
          {showSecond ? (
            <Activity mode={secondMode}>
              <PersonalAssistantNav bot={failedBot} />
            </Activity>
          ) : null}
          <DirectRoomAvatarStack room={room} currentUserId="me" />
        </SidebarProvider>
      );
    }

    const { rerender } = render(
      <Harness showFirst showSecond secondMode="visible" />,
    );

    const direct = screen.getByTestId(`dm-sidebar-avatar-${failedBot.id}`);
    const failed = () =>
      screen.queryByTestId("dm-sidebar-bot-status")?.className ?? "";
    expect(failed()).toContain("bg-semantic-destructive");
    expect(direct).not.toHaveTextContent("online");

    // Hiding the second row in <Activity> runs its layout-effect cleanup while
    // the first row is still mounted and in ERROR.
    rerender(<Harness showFirst showSecond secondMode="hidden" />);

    expect(failed()).toContain("bg-semantic-destructive");
    expect(direct).not.toHaveTextContent("online");

    // Revealing the second row and unmounting the first still leaves the second
    // row publishing ERROR.
    rerender(<Harness showFirst showSecond secondMode="visible" />);
    rerender(<Harness showFirst={false} showSecond secondMode="visible" />);

    expect(failed()).toContain("bg-semantic-destructive");
    expect(direct).not.toHaveTextContent("online");

    // Clearing the last live row restores the default online presence.
    rerender(
      <Harness showFirst={false} showSecond={false} secondMode="visible" />,
    );

    expect(direct).toHaveTextContent("online");
    expect(failed()).toBe("");
  });
});
