import { del } from "@vercel/blob";
import { afterAll, describe, expect, it, vi } from "vitest";

import { createChatRoomFileUploadLink } from "./blob";

/**
 * Opt-in: proves against real Vercel Blob that a chat upload link (SOKD-511)
 * takes one upload of the declared size and type, until it expires. Set
 * LIVE_BLOB_READ_WRITE_TOKEN to a dev store's read-write token to run it.
 */
const token = process.env.LIVE_BLOB_READ_WRITE_TOKEN;
const ROOM_ID = "00000000-0000-4000-8000-000000000511";
const PNG = { filename: "probe.png", contentType: "image/png", size: 8 };
const uploaded: string[] = [];

function put(uploadUrl: string, body: string, type = "image/png") {
  return fetch(uploadUrl, {
    method: "PUT",
    headers: { "x-content-type": type },
    body,
  });
}

describe.runIf(token)("chat upload link on real Blob", () => {
  const live = token ?? "";

  afterAll(async () => {
    if (uploaded.length > 0) await del(uploaded, { token: live });
  });

  it("takes one upload, serves it at the returned URL, then refuses a second", async () => {
    const link = await createChatRoomFileUploadLink(
      "sokd-511",
      ROOM_ID,
      PNG,
      live,
    );

    expect((await put(link.uploadUrl, "12345678")).status).toBe(200);
    uploaded.push(link.url);
    expect(await (await fetch(link.url)).text()).toBe("12345678");
    expect((await put(link.uploadUrl, "87654321")).status).toBe(400);
    expect(await (await fetch(link.url, { cache: "no-store" })).text()).toBe(
      "12345678",
    );
  });

  it("refuses a file larger than declared", async () => {
    const link = await createChatRoomFileUploadLink(
      "sokd-511",
      ROOM_ID,
      PNG,
      live,
    );

    expect((await put(link.uploadUrl, "123456789")).status).toBe(403);
  });

  it("refuses another type", async () => {
    const link = await createChatRoomFileUploadLink(
      "sokd-511",
      ROOM_ID,
      PNG,
      live,
    );

    expect((await put(link.uploadUrl, "12345678", "text/html")).status).toBe(
      403,
    );
  });

  it("refuses an expired link", async () => {
    // Mint as if 15 minutes minus 2 seconds ago, so the link expires in 2 s.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() - 15 * 60_000 + 2_000);
    const link = await createChatRoomFileUploadLink(
      "sokd-511",
      ROOM_ID,
      PNG,
      live,
    );
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 3_000));

    expect((await put(link.uploadUrl, "12345678")).status).toBe(403);
  }, 10_000);
});
