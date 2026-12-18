import { expect, it, vi } from "vitest";
import ShareStrategyPage, { generateMetadata } from "./page";

const read = vi.hoisted(() => vi.fn());
vi.mock("@sokosumi/core-client", () => ({ getSharedCmoStrategy: read }));
vi.mock("../../../../lib/core", () => ({ anonymousCoreClient: () => ({}) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
}));

const page = { params: Promise.resolve({ token: "example" }) };

it.each([400, 404, 410, 422])(
  "sends an invalid or missing share (%d) to the not-found page",
  async (status) => {
    read.mockResolvedValueOnce({ response: new Response(null, { status }) });
    await expect(ShareStrategyPage(page)).rejects.toThrow("not found");
  },
);

it("lets the retry boundary handle an outage without calling the link missing", async () => {
  read.mockRejectedValueOnce(new Error("network"));
  expect((await generateMetadata(page)).title).toBe("Strategy | CMO.XYZ");
  read.mockResolvedValueOnce({ response: new Response(null, { status: 503 }) });
  await expect(ShareStrategyPage(page)).rejects.toThrow(
    "Could not load the shared strategy",
  );
});
