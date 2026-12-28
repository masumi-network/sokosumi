import { describe, expect, it } from "vitest";

import { beforeSendServerEvent } from "./expected-request-errors";
import { redactForSentry } from "./redaction";
import { beforeSendClientEvent } from "./third-party-fetch-errors";

const PAGE = "https://app.sokosumi.com/mailboxes/mb-1";
const THREAD = `${PAGE}/threads/th-1?list=words%3Dsecret%26cursor%3Dc1`;
const STATE =
  "%5B%22%22%2C%7B%22children%22%3A%5B%22mailboxes%22%2C%22__PAGE__%3F%7B%5C%22words%5C%22%3A%5C%22secret%5C%22%7D%22%5D%7D%5D";

const event = () => ({
  type: undefined,
  message: `Failed: ${PAGE}?words=secret`,
  transaction: "GET /mailboxes/[id]",
  request: {
    url: `${PAGE}?words=secret`,
    query_string: "words=secret",
    headers: { referer: THREAD, "Next-Router-State-Tree": STATE },
  },
  breadcrumbs: [
    { category: "navigation", data: { from: "/home", to: THREAD } },
    {
      category: "fetch",
      data: {
        url: "https://core.test/v1/mailboxes/mb-1/threads?q=secret&cursor=c",
      },
    },
  ],
});

describe("redactForSentry", () => {
  it("removes a Mailbox search from an event and keeps the rest", () => {
    const clean = redactForSentry(event());
    expect(JSON.stringify(clean)).not.toContain("secret");
    expect(clean).toEqual({
      type: undefined,
      message: `Failed: ${PAGE}`,
      transaction: "GET /mailboxes/[id]",
      request: { url: PAGE, headers: { referer: `${PAGE}/threads/th-1` } },
      breadcrumbs: [
        {
          category: "navigation",
          data: { from: "/home", to: `${PAGE}/threads/th-1` },
        },
        {
          category: "fetch",
          data: { url: "https://core.test/v1/mailboxes/mb-1/threads" },
        },
      ],
    });
  });

  it("removes it from a span, its query attribute and an encoded address", () => {
    const span = redactForSentry({
      name: "GET /mailboxes/mb-1?words=secret",
      attributes: {
        "url.full": `${PAGE}?words=secret`,
        "url.query": "?words=secret",
        "http.query": "words=secret",
        "http.route": "/mailboxes/[id]",
        "http.request.header.next_router_state_tree": STATE,
        "sentry.link": `/sign-in?returnTo=${encodeURIComponent("/mailboxes/mb-1?words=secret")}`,
      },
    });
    expect(span).toEqual({
      name: "GET /mailboxes/mb-1",
      attributes: {
        "url.full": PAGE,
        "http.route": "/mailboxes/[id]",
        "sentry.link": "/sign-in?returnTo=%2Fmailboxes%2Fmb-1",
      },
    });
  });

  it("removes the router state a page after the Mailbox still sends", () => {
    const span = redactForSentry({
      name: "GET /tasks",
      attributes: { "http.request.header.next_router_state_tree": [STATE] },
    });
    expect(JSON.stringify(span)).not.toContain("secret");
  });

  it("leaves other events as they are", () => {
    const other = {
      request: { url: "https://app.test/tasks?q=a", query_string: "q=a" },
    };
    expect(redactForSentry(other)).toBe(other);
  });

  it("copes with an event that holds itself", () => {
    const loop: Record<string, unknown> = { url: `${PAGE}?words=secret` };
    loop.self = loop;
    const clean = redactForSentry(loop);
    expect(clean.url).toBe(PAGE);
    expect(clean.self).toBe(clean);
  });

  it.each([
    ["client", beforeSendClientEvent],
    ["server", beforeSendServerEvent],
  ])("runs before every %s event", (_, beforeSend) => {
    const sent = beforeSend(event(), {});
    expect(sent).not.toBeNull();
    expect(JSON.stringify(sent)).not.toContain("secret");
  });
});
