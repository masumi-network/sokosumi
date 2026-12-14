import { afterEach, describe, expect, it, vi } from "vitest";

const DSN = "https://key@o1.ingest.sentry.io/1";

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({ NEXT_PUBLIC_SENTRY_DSN: DSN }),
}));

import { POST } from "./route";

function envelope(dsn: string) {
  const body = `${JSON.stringify({ dsn })}\n{"type":"event"}\n{}\n`;
  return new Request("https://app.test/relay", {
    method: "POST",
    headers: { "content-length": String(body.length) },
    body,
  });
}

describe("POST /relay", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards an envelope for Web's DSN to Sentry", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(envelope(DSN));

    expect(response.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "https://o1.ingest.sentry.io/api/1/envelope/",
    );
  });

  it("rejects another project's DSN without calling Sentry", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(envelope("https://key@o1.ingest.sentry.io/2"));

    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
