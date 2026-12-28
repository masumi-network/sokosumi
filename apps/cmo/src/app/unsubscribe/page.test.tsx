import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  unsubscribe: vi.fn(),
  resubscribe: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));

vi.mock("@sokosumi/core-client", () => ({
  unsubscribeCmoRecoveryEmails: m.unsubscribe,
  resubscribeCmoRecoveryEmails: m.resubscribe,
}));
vi.mock("next/navigation", () => ({ redirect: m.redirect }));
vi.mock("../../lib/core", () => ({
  anonymousCoreClient: () => ({ client: "anonymous" }),
}));

const { default: UnsubscribePage } = await import("./page");
const { turnRemindersOff, undoUnsubscribe } = await import("./actions");

async function render(params: Record<string, string>) {
  return renderToStaticMarkup(
    await UnsubscribePage({ searchParams: Promise.resolve(params) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("/unsubscribe", () => {
  it("changes nothing on open: it asks, with one button", async () => {
    const html = await render({ token: "t-1" });
    expect(html).toContain("Stop reminders about unfinished steps?");
    expect(html).toContain("Turn these reminders off");
    expect(m.unsubscribe).not.toHaveBeenCalled();
    expect(html).not.toMatch(/sokosumi/i);
  });

  it("names the morning list of posts when the link came from it", async () => {
    const html = await render({ token: "t-1", about: "posts" });
    expect(html).toContain("Stop the morning list of posts?");
    expect(html).toContain("Stop these emails");
    expect(await render({ token: "t-1", about: "posts", off: "1" })).toContain(
      "the morning list included",
    );
  });

  it("says they are off and offers Undo after the button", async () => {
    const html = await render({ token: "t-1", off: "1" });
    expect(html).toContain("You won&#x27;t get these emails again.");
    expect(html).toContain(">Undo<");
  });

  it("says the link did not work without a token", async () => {
    expect(await render({})).toContain("This link did not work.");
  });

  it("names a failed turn-off and a failed undo on their own page", async () => {
    expect(await render({ token: "t-1", failed: "1" })).toContain(
      "That did not work.",
    );
    expect(await render({ token: "t-1", off: "1", failed: "1" })).toContain(
      "Turning them back on did not work.",
    );
  });
});

describe("unsubscribe actions", () => {
  it("turns them off with the token, then shows they are off", async () => {
    m.unsubscribe.mockResolvedValue({ data: { data: { enabled: false } } });
    await expect(turnRemindersOff("t 1")).rejects.toThrow(
      "redirect:/unsubscribe?token=t+1&off=1",
    );
    expect(m.unsubscribe).toHaveBeenCalledWith({
      client: "anonymous",
      query: { token: "t 1" },
    });
  });

  it("says a refused or failed turn-off failed", async () => {
    m.unsubscribe.mockRejectedValue(new Error("down"));
    await expect(turnRemindersOff("t-1")).rejects.toThrow(
      "redirect:/unsubscribe?token=t-1&failed=1",
    );
  });

  it("turns them back on with Undo, or keeps the off page with the failure", async () => {
    m.resubscribe.mockResolvedValue({ data: { data: { enabled: true } } });
    await expect(undoUnsubscribe("t-1")).rejects.toThrow(
      "redirect:/unsubscribe/undone",
    );
    m.resubscribe.mockResolvedValue({ error: { message: "Invalid" } });
    await expect(undoUnsubscribe("t-1")).rejects.toThrow(
      "redirect:/unsubscribe?token=t-1&off=1&failed=1",
    );
  });
});
