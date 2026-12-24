import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BesideList } from "./beside-list.client";

const load = vi.fn();
let show: () => Promise<void>;

const page = (renderedAt: number) => (
  <BesideList
    mailboxId="mb"
    renderedAt={renderedAt}
    load={load}
    loading={<p>loading</p>}
  />
);

describe("BesideList", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = vi.fn();
        disconnect = vi.fn();
        constructor(callback: IntersectionObserverCallback) {
          show = () =>
            act(async () =>
              callback(
                [{ isIntersecting: true } as IntersectionObserverEntry],
                this as unknown as IntersectionObserver,
              ),
            );
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("reads nothing until it is on screen, then the tab the thread came from", async () => {
    window.history.replaceState(null, "", "/?list=view%3Dmine%26cursor%3Dc1");
    load.mockResolvedValue(<p>mine</p>);
    render(page(1));
    expect(screen.getByText("loading")).toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();
    await show();
    expect(load).toHaveBeenCalledExactlyOnceWith({
      mailboxId: "mb",
      query: "view=mine&cursor=c1",
    });
    expect(screen.getByText("mine")).toBeInTheDocument();
  });

  it("reads again with a refresh, and keeps the list when that fails", async () => {
    load.mockResolvedValueOnce(<p>first</p>);
    const { rerender } = render(page(1));
    await show();
    load.mockRejectedValueOnce(new Error("offline"));
    rerender(page(2));
    await show();
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.getByText("first")).toBeInTheDocument();
    load.mockResolvedValueOnce(<p>second</p>);
    rerender(page(3));
    await show();
    expect(screen.getByText("second")).toBeInTheDocument();
  });
});
