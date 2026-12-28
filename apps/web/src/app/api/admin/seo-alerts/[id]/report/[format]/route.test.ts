import { createClient } from "@sokosumi/core-client/client";
import { expect, it, vi } from "vitest";
import { GET } from "./route";

const { read, admin } = vi.hoisted(() => ({ read: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/auth/admin-access", () => ({ requireAdminSession: admin }));
vi.mock("@/lib/clients/core.client", () => ({
  createCoreGeneratedClient: async () =>
    createClient({ baseUrl: "https://core.example/v1", fetch: read }),
}));

const id = "01960001-0001-7001-8001-000000000002";
const open = (format: string, query = "") =>
  GET(new Request("https://app.example/report/" + format + query), {
    params: Promise.resolve({ id, format }),
  });

it("checks admin before asking Core and streams the exact bytes as an attachment", async () => {
  admin.mockRejectedValueOnce(new Error("not admin"));
  await expect(open("json")).rejects.toThrow("not admin");
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce(
    new Response('{"score": 0.000}', {
      headers: { "Content-Type": "application/json" },
    }),
  );
  const response = await open("json");
  expect(String(read.mock.calls[0][0])).toBe(
    "https://core.example/v1/admin/seo-alerts/" + id + "/report/json",
  );
  expect(response.headers.get("content-disposition")).toContain("attachment");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.text()).toBe('{"score": 0.000}');
});
it("previews only PDF inline as PDF, and other reports as inert text", async () => {
  for (const [format, mime] of [
    ["pdf", "application/pdf"],
    ["markdown", "text/markdown"],
    ["json", "application/json"],
  ]) {
    read.mockResolvedValueOnce(
      new Response("report", { headers: { "Content-Type": mime } }),
    );
    const result = await open(format, "?view=1");
    expect(result.headers.get("content-disposition")).toContain("inline");
    expect(result.headers.get("content-type")).toContain(
      format === "pdf" ? mime : "text/plain",
    );
  }
  read.mockResolvedValueOnce(
    new Response("unexpected", { headers: { "Content-Type": "text/html" } }),
  );
  expect((await open("pdf", "?view=1")).status).toBe(404);
});
