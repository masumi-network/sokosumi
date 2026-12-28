import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("@/lib/auth/route-session", () => ({
  readRouteSession: async () => ({ status: "signedIn" }),
}));
vi.mock("@/lib/clients/utils/core-api-base-url", () => ({
  getServerCoreApiBaseUrl: () => "https://core.test/v1",
}));

const params = {
  id: "mb",
  threadId: "th",
  emailId: "../../e1",
  attachmentId: "a1?x=1",
};
const get = () =>
  GET(new NextRequest("http://localhost/api/mailboxes/x"), {
    params: Promise.resolve(params),
  });

afterEach(() => vi.unstubAllGlobals());

it("streams Core's download with its safe headers, and never stores it", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response("bytes", {
      headers: {
        "content-type": "text/plain",
        "content-disposition": 'attachment; filename="page.html.txt"',
        "content-security-policy": "sandbox; default-src 'none'",
      },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const response = await get();
  expect(fetchMock.mock.calls[0]?.[0]).toBe(
    "https://core.test/v1/mailboxes/mb/threads/th/emails/..%2F..%2Fe1/attachments/a1%3Fx%3D1",
  );
  expect(await response.text()).toBe("bytes");
  expect(Object.fromEntries(response.headers)).toMatchObject({
    "content-type": "text/plain",
    "content-disposition": 'attachment; filename="page.html.txt"',
    "content-security-policy": "sandbox; default-src 'none'",
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
  });
});

it.each([
  [404, 404],
  // Busy is not gone: the browser may try again.
  [429, 503],
  [503, 503],
])("answers Core's %i with %i", async (status, expected) => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response("{}", { status })),
  );
  const response = await get();
  expect(response.status).toBe(expected);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});
