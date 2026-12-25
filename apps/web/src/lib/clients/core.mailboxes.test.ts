import { createClient } from "@sokosumi/core-client/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createMailboxesClient } from "./core.mailboxes";

const fetch = vi.fn<typeof globalThis.fetch>();
const core = createMailboxesClient(async () =>
  createClient({
    baseUrl: "https://core.example",
    fetch,
  }),
);
const email = {
  to: ["ann@example.com"],
  subject: "Hello",
  text: "Hi",
  draftId: "0193a5b0-0000-7000-8000-0000000000d1",
};
const reply = {
  inReplyToEmailId: "e-1",
  expectedRecipients: ["ann@example.com"],
  text: "Hi",
  draftId: email.draftId,
};

function sent(call: number) {
  const [url, init] = fetch.mock.calls[call] ?? [];
  return new Request(url as string, init);
}

describe("Mailbox sends", () => {
  beforeEach(() => {
    fetch.mockReset();
    fetch.mockImplementation(async () =>
      Response.json({
        data: { threads: [] },
        meta: { timestamp: "2026-12-24T10:00:00.000Z", requestId: "r" },
      }),
    );
  });

  it.each([
    [email, (files?: File[]) => core.postMailboxEmail("mb", email, files)],
    [
      reply,
      (files?: File[]) => core.postMailboxReply("mb", "th", reply, files),
    ],
  ])(
    "carries files beside the message, and is JSON without",
    async (message, send) => {
      await send([new File(["hello"], "Angebot ü.pdf")]);
      const request = sent(0);
      expect(request.headers.get("Content-Type")).toMatch(
        /^multipart\/form-data; boundary=/,
      );
      const form = await request.formData();
      expect(JSON.parse(form.get("message") as string)).toEqual(message);
      const [file] = form.getAll("files") as File[];
      expect(file?.name).toBe("Angebot ü.pdf");
      expect(await file?.text()).toBe("hello");

      await send([]);
      const plain = sent(1);
      expect(plain.headers.get("Content-Type")).toBe("application/json");
      expect(await plain.json()).toEqual(message);
    },
  );

  it("searches with the words and the page", async () => {
    await core.searchMailboxThreads("mb", "Q&A", "c1");
    const url = new URL(sent(0).url);
    expect(url.pathname).toMatch(/\/mailboxes\/mb\/threads$/);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: "Q&A",
      cursor: "c1",
    });
  });

  it("saves and deletes an internal note on its own address", async () => {
    const note = { id: email.draftId, text: "Hi" };
    await core.postMailboxThreadNote("mb", "th", note);
    expect(sent(0).method).toBe("POST");
    expect(sent(0).url).toMatch(/\/mailboxes\/mb\/threads\/th\/notes$/);
    expect(await sent(0).json()).toEqual(note);
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await core.deleteMailboxThreadNote("mb", "th", note.id);
    expect(sent(1).method).toBe("DELETE");
    expect(sent(1).url).toMatch(new RegExp(`/notes/${note.id}$`));
  });
});
