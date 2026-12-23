import { act, render, screen } from "@testing-library/react";
import { createTranslator } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "App.Mailboxes.ComposePause") =>
    createTranslator({ locale: "en", messages: en, namespace }),
  getFormatter: async () => ({ dateTime: () => "Dec 30, 2026" }),
}));

import { ComposePause } from "./compose-pause";

describe("ComposePause", () => {
  afterEach(() => vi.useRealTimers());

  it("reads the page again when the pause ends, and keeps the text beside it", async () => {
    vi.useFakeTimers();
    const pause = {
      reason: "bounced" as const,
      until: new Date(Date.now() + 60_000),
    };
    const page = (notice: React.ReactNode) => (
      <>
        {notice}
        <textarea />
      </>
    );
    const { rerender } = render(page(await ComposePause({ pause })));
    const text = screen.getByRole<HTMLTextAreaElement>("textbox");
    text.value = "Half an email";
    act(() => vi.advanceTimersByTime(60_000));
    expect(refresh).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1_000));
    expect(refresh).toHaveBeenCalledOnce();
    // What the refresh brings: the same page without the notice.
    rerender(page(null));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("textbox")).toBe(text);
    expect(text).toHaveValue("Half an email");
  });

  it.each(["complained", "bounced"] as const)(
    "says why (%s), until when, and that replies go on",
    async (reason) => {
      render(await ComposePause({ pause: { reason, until: new Date() } }));
      const notice = screen.getByRole("status");
      expect(notice).toHaveTextContent(en.App.Mailboxes.ComposePause[reason]);
      expect(notice).toHaveTextContent("Dec 30, 2026");
      expect(notice).toHaveTextContent("You can still reply");
    },
  );
});
