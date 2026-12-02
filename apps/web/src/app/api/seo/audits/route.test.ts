import { beforeEach, describe, expect, it, vi } from "vitest";
import { seoViewerHeaders } from "@/lib/seo/owner";

const mocks = vi.hoisted(() => ({ readSession: vi.fn(), list: vi.fn() }));
vi.mock("@/lib/auth/route-session", async () => ({
  ...(await vi.importActual<typeof import("@/lib/auth/route-session")>(
    "@/lib/auth/route-session",
  )),
  readRouteSession: mocks.readSession,
}));
vi.mock("@/lib/services/seo.service", () => ({
  seoServiceNoRedirect: { listAudits: mocks.list },
}));

import { GET } from "./route";

const ids = [
  "0195d2c4-8a1f-7c3e-9b2a-4f6d8e1a2b3c",
  "0195d2c4-8a1f-7c3e-9b2a-4f6d8e1a2b3d",
];

const PROJECT = "39d1c2a6-aade-4322-aed5-3f139a34b127";

function read(query: string, organizationId: string | null = null) {
  return GET(
    new Request(`https://web.test/api/seo/audits${query}`, {
      headers: seoViewerHeaders("u-1", organizationId),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readSession.mockResolvedValue({
    status: "authenticated",
    session: { user: { id: "u-1" }, session: { activeOrganizationId: null } },
  });
  mocks.list.mockResolvedValue({ audits: [], pagination: null });
});

describe("Audit list read", () => {
  it("passes the list scope to Core and never caches the answer", async () => {
    const response = await read(
      `?projectId=${PROJECT}&status=archived&cursor=c1&limit=100`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.list).toHaveBeenCalledWith({
      projectId: PROJECT,
      status: "archived",
      cursor: "c1",
      limit: 100,
    });
  });

  it("rejects a page larger than Core's largest", async () => {
    expect((await read("?limit=101")).status).toBe(400);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("rejects a viewer left over from another organization", async () => {
    const response = await read("", "org-a");
    expect(response.status).toBe(409);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("rejects a project id that is not a uuid", async () => {
    expect((await read("?projectId=nope")).status).toBe(400);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("answers 401 when signed out", async () => {
    mocks.readSession.mockResolvedValue({ status: "signedOut" });
    expect((await read("")).status).toBe(401);
  });

  it("forwards the ids of the rows a search shows to Core", async () => {
    const response = await read(`?limit=2&ids=${ids.join("%2C")}`);

    expect(response.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith({
      limit: 2,
      ids: ids.join(","),
    });
  });

  it("refuses an ids list longer than one page before reaching Core", async () => {
    const response = await read(
      `?ids=${Array.from({ length: 101 }, () => ids[0]).join(",")}`,
    );

    expect(response.status).toBe(400);
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
