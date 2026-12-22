import { act, cleanup, render, renderHook } from "@testing-library/react";
import { Activity } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ably/realtime-channel-environment", () => ({
  getRealtimeChannelEnvironment: () => ({
    network: "Mainnet",
    vercelEnv: "production",
  }),
}));

const { ablyState, createTestClient, refreshMock, replaceMock } = vi.hoisted(
  () => {
    interface TestChannel {
      attach: ReturnType<typeof vi.fn>;
      detach: ReturnType<typeof vi.fn>;
      subscribe: ReturnType<typeof vi.fn>;
      unsubscribe: ReturnType<typeof vi.fn>;
    }

    const channels = new Map<string, TestChannel>();
    const authorize = vi.fn();
    function createClient() {
      return {
        auth: { authorize },
        channels: {
          get: (name: string) => {
            const existing = channels.get(name);
            if (existing) {
              return existing;
            }
            const channel: TestChannel = {
              attach: vi.fn(() => Promise.resolve()),
              detach: vi.fn(() => Promise.resolve()),
              subscribe: vi.fn(() => Promise.resolve()),
              unsubscribe: vi.fn(),
            };
            channels.set(name, channel);
            return channel;
          },
        },
        connection: {
          state: "connected",
          on: vi.fn(),
          off: vi.fn(),
        },
      };
    }

    return {
      ablyState: {
        authorize,
        channels,
        client: createClient(),
      },
      createTestClient: createClient,
      refreshMock: vi.fn(),
      replaceMock: vi.fn(),
    };
  },
);

vi.mock("ably/react", () => ({
  useAbly: () => ablyState.client,
}));

vi.mock("@/hooks/use-calendar-refresh", () => ({
  useCalendarRefresh: () => refreshMock,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock, replace: replaceMock }),
}));

import { useCalendarRealtime } from "./use-calendar-realtime";

const USER_ID = "user_1";
const WORKSPACE_A = "11111111-1111-7111-8111-111111111111";
const WORKSPACE_B = "22222222-2222-7222-8222-222222222222";
const CALENDAR_CHANNEL_A = `calendar:workspace_${WORKSPACE_A}:user_${USER_ID}`;
const CALENDAR_CHANNEL_B = `calendar:workspace_${WORKSPACE_B}:user_${USER_ID}`;
const CONTROL_CHANNEL = `calendar_control:user_${USER_ID}`;

async function flushAsync() {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) {
      await Promise.resolve();
    }
  });
}

function registeredHandler(channelName: string, eventName: string) {
  const channel = ablyState.channels.get(channelName);
  const call = channel?.subscribe.mock.calls.find(
    ([subscribedEvent]) => subscribedEvent === eventName,
  );
  if (!call) {
    throw new Error(
      `Expected ${channelName} to subscribe to event "${eventName}"`,
    );
  }
  return call[1] as (message: { data: unknown }) => void;
}

describe("useCalendarRealtime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    ablyState.channels.clear();
    ablyState.client = createTestClient();
    ablyState.authorize.mockResolvedValue({
      capability: JSON.stringify({
        [CALENDAR_CHANNEL_A]: ["subscribe"],
        [CALENDAR_CHANNEL_B]: ["subscribe"],
        [CONTROL_CHANNEL]: ["subscribe"],
      }),
    });
  });

  afterEach(() => {
    // Unmount first: React removes its own portals from the body.
    cleanup();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("detaches the old workspace channel and subscribes to the new one on workspace switch", async () => {
    const { rerender } = renderHook(
      ({ workspaceId }: { workspaceId: string }) =>
        useCalendarRealtime({
          currentUserId: USER_ID,
          workspaceId,
          onAccessRevoked: vi.fn(),
          onInvalidated: vi.fn(),
        }),
      { initialProps: { workspaceId: WORKSPACE_A } },
    );

    await flushAsync();
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL_A)?.subscribe,
    ).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();

    rerender({ workspaceId: WORKSPACE_B });
    await flushAsync();

    expect(
      ablyState.channels.get(CALENDAR_CHANNEL_A)?.unsubscribe,
    ).toHaveBeenCalledTimes(1);
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL_A)?.detach,
    ).toHaveBeenCalledTimes(1);
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL_B)?.subscribe,
    ).toHaveBeenCalledTimes(1);
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("detaches on React Activity hide and resyncs on reveal", async () => {
    function Probe() {
      useCalendarRealtime({
        currentUserId: USER_ID,
        workspaceId: WORKSPACE_A,
        onAccessRevoked: vi.fn(),
        onInvalidated: vi.fn(),
      });
      return null;
    }

    const { rerender } = render(
      <Activity mode="visible">
        <Probe />
      </Activity>,
    );

    await flushAsync();
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL_A)?.subscribe,
    ).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();

    rerender(
      <Activity mode="hidden">
        <Probe />
      </Activity>,
    );

    expect(
      ablyState.channels.get(CALENDAR_CHANNEL_A)?.unsubscribe,
    ).toHaveBeenCalledTimes(1);
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL_A)?.detach,
    ).toHaveBeenCalledTimes(1);
    expect(
      ablyState.channels.get(CONTROL_CHANNEL)?.unsubscribe,
    ).toHaveBeenCalledTimes(1);

    rerender(
      <Activity mode="visible">
        <Probe />
      </Activity>,
    );

    await flushAsync();
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL_A)?.subscribe,
    ).toHaveBeenCalledTimes(2);
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("dispatches calendar_invalidated and calendar_access_revoked events to refresh and revoke", async () => {
    const onInvalidated = vi.fn();
    const onAccessRevoked = vi.fn();

    renderHook(() =>
      useCalendarRealtime({
        currentUserId: USER_ID,
        workspaceId: WORKSPACE_A,
        onAccessRevoked,
        onInvalidated,
      }),
    );

    await flushAsync();
    refreshMock.mockClear();

    const handleInvalidated = registeredHandler(
      CALENDAR_CHANNEL_A,
      "calendar_invalidated",
    );
    act(() => {
      handleInvalidated({
        data: {
          id: "evt_1",
          workspaceId: WORKSPACE_A,
          projectId: null,
          calendarRevision: 1,
          payload: {},
        },
      });
    });

    expect(onInvalidated).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);

    ablyState.authorize.mockResolvedValueOnce({
      capability: JSON.stringify({
        [CONTROL_CHANNEL]: ["subscribe"],
      }),
    });

    const handleAccessRevoked = registeredHandler(
      CONTROL_CHANNEL,
      "calendar_access_revoked",
    );
    act(() => {
      handleAccessRevoked({
        data: {
          workspaceId: WORKSPACE_A,
          organizationId: "org_1",
          at: "2026-11-20T21:00:00.000Z",
        },
      });
    });

    await flushAsync();
    expect(onAccessRevoked).toHaveBeenCalledTimes(1);
    expect(replaceMock).toHaveBeenCalledWith("/");
    expect(refreshMock).toHaveBeenCalledTimes(2);
  });

  async function returnToTab() {
    act(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flushAsync();
  }

  async function mountCalendar() {
    renderHook(() =>
      useCalendarRealtime({
        currentUserId: USER_ID,
        workspaceId: WORKSPACE_A,
        onInvalidated: vi.fn(),
      }),
    );
    await flushAsync();
  }

  it("refreshes on a return to the tab at most once per 30 seconds", async () => {
    await mountCalendar();

    await returnToTab();
    expect(refreshMock).toHaveBeenCalledOnce();

    act(() => {
      vi.advanceTimersByTime(29_999);
    });
    await returnToTab();
    expect(refreshMock).toHaveBeenCalledOnce();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    await returnToTab();
    expect(refreshMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["dialog", "input"],
    ["dialog", "textarea"],
    ["alertdialog", "input"],
  ])(
    "does not refresh on return while a %s with an %s is open",
    async (role, field) => {
      await mountCalendar();
      const surface = document.createElement("div");
      surface.setAttribute("role", role);
      surface.append(document.createElement(field));
      document.body.append(surface);

      await returnToTab();
      expect(refreshMock).not.toHaveBeenCalled();

      surface.remove();
      await returnToTab();
      expect(refreshMock).toHaveBeenCalledOnce();
    },
  );

  it("refreshes on return while an open popover has nothing to type in", async () => {
    await mountCalendar();
    const details = document.createElement("div");
    details.setAttribute("role", "dialog");
    details.append(document.createElement("button"));
    document.body.append(details);

    await returnToTab();
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("refreshes on return past a form that a hidden Activity keeps in the DOM", async () => {
    await mountCalendar();
    // Next keeps a left route like this: its portals stay, not displayed.
    const form = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        {createPortal(
          <div role="dialog">
            <input />
          </div>,
          document.body,
        )}
      </Activity>
    );
    const { rerender } = render(form("visible"));
    rerender(form("hidden"));
    expect(document.querySelector('[role="dialog"] input')).not.toBeNull();

    await returnToTab();
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "a closing popover",
      '<div role="dialog" data-state="closed"><input></div>',
    ],
    ["a hidden wrapper", '<div hidden><div role="dialog"><input></div></div>'],
    [
      "a dialog with a hidden input only",
      '<div role="dialog"><input type="hidden"></div>',
    ],
  ])("refreshes on return past %s", async (_name, html) => {
    await mountCalendar();
    document.body.innerHTML = html;

    await returnToTab();
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("does not refresh on return while a dialog holds a bare contenteditable", async () => {
    await mountCalendar();
    document.body.innerHTML =
      '<div role="dialog"><div contenteditable=""></div></div>';

    await returnToTab();
    expect(refreshMock).not.toHaveBeenCalled();
  });
});
