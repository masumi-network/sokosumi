// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connectMock = vi.fn();
vi.mock("@/lib/actions/soko-bot/action", () => ({
  connectSokoBotIntegrationAction: (...a: unknown[]) => connectMock(...a),
}));

import { COMPOSIO_BOT_ID_STORAGE_KEY } from "@/lib/composio/oauth-popup-protocol";
import { startSokoBotConnect } from "../start-integration-connect";

const BOT_ID = "8a7f2c1e-4b3d-4e5f-9a8b-1c2d3e4f5a6b";

describe("startSokoBotConnect", () => {
  const assign = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    vi.stubGlobal("location", { origin: "https://app.test", assign });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("takes GitHub links to the right bot for access selection before OAuth", async () => {
    await startSokoBotConnect("GitHub", { botId: BOT_ID });
    expect(assign).toHaveBeenCalledWith(`/soko-bots/${BOT_ID}?connect=github`);
    await startSokoBotConnect("github");
    expect(assign).toHaveBeenCalledWith("/personal-assistant?connect=github");
    expect(connectMock).not.toHaveBeenCalled();
  });

  it("preserves the chat return path through the GitHub access choice", async () => {
    const returnTo = "/chat/rooms/one?thread=2";
    await startSokoBotConnect("github", { returnTo });
    const search = "?connect=github&next=%2Fchat%2Frooms%2Fone%3Fthread%3D2";
    expect(assign).toHaveBeenCalledWith(`/personal-assistant${search}`);
    vi.stubGlobal("location", { origin: "https://app.test", search, assign });
    connectMock.mockResolvedValue({ ok: true, value: { redirectUrl: "r" } });
    await startSokoBotConnect("github", { githubAccess: "read_only" });
    const url = new URL(connectMock.mock.calls[0][0].returnUrl);
    expect(url.searchParams.get("next")).toBe(returnTo);
  });

  it("stores a shared bot for the callback and leaves for Composio", async () => {
    connectMock.mockResolvedValue({ ok: true, value: { redirectUrl: "r" } });
    await expect(
      startSokoBotConnect("gmail", { botId: BOT_ID }),
    ).resolves.toBeNull();
    expect(connectMock).toHaveBeenCalledWith({
      provider: "gmail",
      returnUrl: `https://app.test/personal-assistant/integrations/return?provider=gmail&botId=${BOT_ID}`,
      botId: BOT_ID,
    });
    expect(window.sessionStorage.getItem(COMPOSIO_BOT_ID_STORAGE_KEY)).toBe(
      BOT_ID,
    );
    expect(assign).toHaveBeenCalledWith("r");
  });

  it("stays in the tab and returns Core's refusal", async () => {
    const error = { code: "FORBIDDEN", message: "no" };
    connectMock.mockResolvedValue({ ok: false, error });
    await expect(startSokoBotConnect("gmail", { botId: BOT_ID })).resolves.toBe(
      error,
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("returns an error instead of throwing when the action never answers", async () => {
    connectMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(startSokoBotConnect("gmail")).resolves.toEqual({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(assign).not.toHaveBeenCalled();
  });

  it("asks the return page to land on a given path", async () => {
    connectMock.mockResolvedValue({ ok: true, value: { redirectUrl: "r" } });
    await startSokoBotConnect("gmail", { returnTo: "/chat/rooms/room-1" });
    expect(connectMock).toHaveBeenCalledWith({
      provider: "gmail",
      returnUrl:
        "https://app.test/personal-assistant/integrations/return?provider=gmail&next=%2Fchat%2Frooms%2Froom-1",
      botId: undefined,
    });
  });
});
