import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/tasks",
}));

import { markPageOnScreen } from "@/lib/navigation/navigation-start";
import { startNavigation } from "@/test/pending-navigation";
import {
  NavigationProgress,
  useNavPathname,
} from "./navigation-progress.client";

function NavPathname() {
  return <output>{useNavPathname()}</output>;
}

function bar() {
  return document.querySelector('[data-slot="navigation-progress"]');
}

describe("NavigationProgress", () => {
  beforeEach(() => {
    render(
      <NavigationProgress>
        <NavPathname />
      </NavigationProgress>,
    );
  });

  it("shows the bar and the destination from the click until the page arrives", async () => {
    expect(bar()).toHaveAttribute("data-pending", "false");

    const arrive = await startNavigation("/calendar?view=week");
    try {
      expect(bar()).toHaveAttribute("data-pending", "true");
      expect(screen.getByRole("status")).toHaveTextContent("/calendar");
      expect(screen.getByRole("status")).not.toHaveTextContent("view=week");
    } finally {
      await arrive();
    }

    expect(bar()).toHaveAttribute("data-pending", "false");
    expect(screen.getByRole("status")).toHaveTextContent("/tasks");
  });

  it("stays quiet for a search-param change on the same page", async () => {
    const arrive = await startNavigation("/tasks?view=board");
    try {
      expect(bar()).toHaveAttribute("data-pending", "false");
    } finally {
      await arrive();
    }
  });

  it("stays quiet for a page a cache already paints, and still moves the nav rows", async () => {
    markPageOnScreen("/calendar");
    const arrive = await startNavigation("/calendar");
    try {
      expect(bar()).toHaveAttribute("data-pending", "false");
      expect(screen.getByRole("status")).toHaveTextContent("/calendar");
    } finally {
      await arrive();
    }

    // The mark covers that one navigation only.
    const arriveAgain = await startNavigation("/calendar");
    try {
      expect(bar()).toHaveAttribute("data-pending", "true");
    } finally {
      await arriveAgain();
    }
  });

  // On back and forward the browser moves the address before Next starts.
  it("shows the bar when the address bar already names the destination", async () => {
    window.history.replaceState(null, "", "/calendar");
    const arrive = await startNavigation(window.location.href);
    try {
      expect(bar()).toHaveAttribute("data-pending", "true");
      expect(screen.getByRole("status")).toHaveTextContent("/calendar");
    } finally {
      await arrive();
      window.history.replaceState(null, "", "/");
    }
  });

  // Next leaves its router alone, and so the navigation, for a `replaceState`
  // that carries its own `__NA` state.
  it("keeps a URL write away from the router while a page is opening", async () => {
    window.history.replaceState({ __NA: true }, "", "/tasks");
    const write = vi.spyOn(window.history, "replaceState");
    try {
      const arrive = await startNavigation("/calendar");
      try {
        window.history.replaceState(null, "", "/tasks?query=a");
        expect(write).toHaveBeenLastCalledWith(
          { __NA: true },
          "",
          "/tasks?query=a",
        );
      } finally {
        await arrive();
      }

      window.history.replaceState(null, "", "/tasks");
      expect(write).toHaveBeenLastCalledWith(null, "", "/tasks");
    } finally {
      write.mockRestore();
      window.history.replaceState(null, "", "/");
    }
  });

  // A cancelled "Leave site?" prompt leaves the navigation pending for good.
  it("lets URL writes reach the router once a hard navigation starts", async () => {
    window.history.replaceState({ __NA: true }, "", "/tasks");
    const write = vi.spyOn(window.history, "replaceState");
    try {
      const arrive = await startNavigation("/calendar");
      try {
        window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
        window.history.replaceState(null, "", "/tasks?query=a");
        expect(write).toHaveBeenLastCalledWith(null, "", "/tasks?query=a");
      } finally {
        await arrive();
      }
    } finally {
      write.mockRestore();
      window.history.replaceState(null, "", "/");
    }
  });
});
