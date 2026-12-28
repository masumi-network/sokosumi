import type { Window as HappyDomWindow } from "happy-dom";
import { expect, it } from "vitest";

it("does not request an iframe's src, and still gives it a document", async () => {
  const requested: string[] = [];
  const { happyDOM } = window as unknown as HappyDomWindow;
  const { settings } = happyDOM;
  const { interceptor } = settings.fetch;
  // Answers in place of the network, so a regression never leaves the process.
  settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request, window }) => {
      requested.push(request.url);
      return new window.Response("");
    },
  };
  try {
    const remote = document.createElement("iframe");
    remote.src = "https://iframe.invalid/";
    const blank = document.createElement("iframe");
    document.body.append(remote, blank);

    await happyDOM.waitUntilComplete();

    expect(requested).toEqual([]);
    expect(blank.contentDocument?.body).toBeTruthy();
  } finally {
    settings.fetch.interceptor = interceptor;
  }
});
