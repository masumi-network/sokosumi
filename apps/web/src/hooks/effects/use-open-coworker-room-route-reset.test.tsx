import { act, render } from "@testing-library/react";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useOpenCoworkerRoomRouteReset } from "./use-open-coworker-room-route-reset";

const { pathnameRef } = vi.hoisted(() => ({
  pathnameRef: { current: "/agents" },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameRef.current,
}));

function Probe({ onReset }: { onReset: () => void }) {
  useOpenCoworkerRoomRouteReset(onReset);
  return null;
}

describe("useOpenCoworkerRoomRouteReset", () => {
  beforeEach(() => {
    pathnameRef.current = "/agents";
  });

  it("resets on a pathname change but not on an unrelated render", () => {
    const onReset = vi.fn();
    const { rerender } = render(<Probe onReset={onReset} />);
    onReset.mockClear();

    rerender(<Probe onReset={onReset} />);
    expect(onReset).not.toHaveBeenCalled();

    pathnameRef.current = "/chat/rooms/room-1";
    rerender(<Probe onReset={onReset} />);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("resets when a route kept in Activity is shown again", () => {
    const onReset = vi.fn();
    const tree = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Probe onReset={onReset} />
      </Activity>
    );
    const { rerender } = render(tree("visible"));
    act(() => rerender(tree("hidden")));
    onReset.mockClear();

    act(() => rerender(tree("visible")));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
