import { beforeEach, expect, it, vi } from "vitest";
import {
  createPausedMetaAd,
  launchMetaPackage,
  metaAudience,
} from "./meta-ads";

const proxy = vi.hoisted(() => vi.fn());
vi.mock("@/clients/composio.client", async (original) => ({
  ...(await original<typeof import("@/clients/composio.client")>()),
  projectComposioFetch: proxy,
}));
vi.mock("@/helpers/drive-file-download", () => ({
  downloadDriveFile: vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]) })),
}));
const input = {
  connectedAccountId: "ca_1",
  executorUserId: "project",
  adAccountId: "act_1",
  currency: "EUR",
};
const preview = {
  entryId: "m1",
  headline: "Autumn",
  primary: "New collection",
  description: "Boots",
  button: "SHOP_NOW",
  url: "https://shop.de/?utm_content=1",
  name: "Autumn",
  revision: "abc",
  country: "DE",
  language: "de",
  pages: [{ id: "42", name: "Shop" }],
  media: { kind: "image" as const, url: "https://shop.de/1.png" },
  currency: "EUR",
  maxDaily: 20,
  account: "act_1",
  locales: [5],
};
function reply(data: unknown) {
  proxy.mockResolvedValueOnce(Response.json({ status: 200, data }));
}
function requests() {
  return proxy.mock.calls.map(([, request]) => request.jsonBody);
}
beforeEach(() => proxy.mockReset());
it("stops when Meta reports another currency or no linked Page", async () => {
  reply({ currency: "USD" });
  await expect(metaAudience(input, "de")).rejects.toThrow(/currency/);
  reply({ currency: "EUR" });
  reply({ data: [] });
  await expect(metaAudience(input, "de")).rejects.toThrow(/Facebook Page/);
  expect(requests().every((r) => r.method === "GET")).toBe(true);
});
it("uploads the actual image and builds the entire paused hierarchy with one campaign budget in minor units", async () => {
  reply({ images: { bytes: { hash: "abc" } } });
  for (const id of ["11", "22", "33", "44"]) reply({ id });
  const pack = await createPausedMetaAd(input, preview, "42", 10.25);
  expect(pack).toMatchObject({
    creativeId: "11",
    campaignId: "22",
    adSetId: "33",
    adId: "44",
  });
  const calls = requests();
  expect(calls.map((c) => c.endpoint.split("/").pop())).toEqual([
    "adimages",
    "adcreatives",
    "campaigns",
    "adsets",
    "ads",
  ]);
  expect(calls[0].body.bytes).toBe("AQID");
  expect(calls[1].body.object_story_spec).toMatchObject({
    page_id: "42",
    link_data: {
      image_hash: "abc",
      link: preview.url,
      name: preview.headline,
      description: preview.description,
      message: preview.primary,
      call_to_action: { type: "SHOP_NOW" },
    },
  });
  expect(calls[2].body.daily_budget).toBe(1025);
  expect(calls[3].body).toMatchObject({
    campaign_id: "22",
    targeting: {
      geo_locations: { countries: ["DE"] },
      locales: [5],
      age_min: 18,
      age_max: 65,
    },
  });
  expect(calls[4].body).toMatchObject({
    adset_id: "33",
    creative: { creative_id: "11" },
  });
  expect(calls.slice(2).every((c) => c.body.status === "PAUSED")).toBe(true);
});
it("waits for a video thumbnail and never activates on partial failure", async () => {
  reply({ id: "10" });
  reply({
    picture: "https://meta.example/thumb",
    status: { video_status: "ready" },
  });
  reply({ id: "11" });
  reply({ id: "22" });
  reply({ error: {} });
  await expect(
    createPausedMetaAd(
      input,
      { ...preview, media: { kind: "video", url: "https://shop.de/ad.mp4" } },
      "42",
      5,
    ),
  ).rejects.toThrow(/22 paused/);
  expect(requests()[2].body.object_story_spec.video_data.video_id).toBe("10");
  expect(requests().some((r) => r.body?.status === "ACTIVE")).toBe(false);
});
it("refuses changed budgets and activates only the reviewed hierarchy, parent last", async () => {
  const pack = {
    preview,
    pageId: "42",
    dailyBudget: 5,
    campaignId: "22",
    adSetId: "33",
    adId: "44",
    creativeId: "11",
  };
  const campaign = {
    account_id: "1",
    status: "PAUSED",
    adsets: {
      data: [
        { id: "33", ads: { data: [{ id: "44", creative: { id: "11" } }] } },
      ],
    },
  };
  reply({ currency: "EUR" });
  reply({ ...campaign, daily_budget: 501 });
  await expect(launchMetaPackage(input, pack)).rejects.toThrow(/changed/);
  reply({ currency: "EUR" });
  reply({ ...campaign, daily_budget: 500 });
  for (let i = 0; i < 3; i++) reply({ success: true });
  await launchMetaPackage(input, pack);
  expect(
    requests()
      .filter((r) => r.method === "POST")
      .map((r) => r.endpoint.split("/").pop()),
  ).toEqual(["44", "33", "22"]);
});
