import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  casesFile,
  type Evidence,
  entryPoints,
  fixtures,
  gatewayAuthMode,
  hash,
  sanitize,
  selectCases,
} from "../../../scripts/studio-image-evals-data.mjs";
import {
  catalogFalPrices,
  installMeter,
  ledger,
  meteredImageModels,
  reserve,
} from "../../../scripts/studio-image-evals-meter.mjs";
import {
  compare,
  exactText,
  inspect,
  renderRun,
} from "../../../scripts/studio-image-evals-report.mjs";

const folders: string[] = [];
afterEach(async () => {
  for (const dir of folders.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function folder() {
  const path = await mkdtemp(join(tmpdir(), "visual-eval-unit-"));
  folders.push(path);
  return path;
}
describe("Studio image evaluation evidence", () => {
  it("prices each Cuso fallback model before admitting generation or edit calls", async () => {
    const { imageModel } = await import("./catalog");
    const { creditsPerImage } = await import("./image-model");
    for (const id of ["seedream-5-pro", "nano-banana-2-1"] as const) {
      expect(meteredImageModels).toContain(id);
      const model = imageModel(id);
      expect(model.editEndpoint).toBeTruthy();
      expect(
        creditsPerImage(model, { aspectRatio: "1:1", resolution: "1K" }),
      ).toBeGreaterThan(0);
    }
  });
  it("prefers a usable API key and falls back to native OIDC", () => {
    expect(gatewayAuthMode("local-key", "local-token")).toBe("api-key");
    expect(gatewayAuthMode("sensitive-placeholder", "local-token")).toBe(
      "oidc",
    );
    expect(gatewayAuthMode(undefined, "local-token")).toBe("oidc");
    expect(gatewayAuthMode(" ", "redacted")).toBeUndefined();
  });
  it("adds the portrait parent before an edit and limits the baseline to four cases", async () => {
    const data = await casesFile();
    expect(selectCases(data.cases, "baseline", "all")).toHaveLength(4);
    expect(
      selectCases(data.cases, "all", "studio-chat", "studio-parent-edit").map(
        (c) => c.id,
      ),
    ).toEqual(["studio-portrait-text", "studio-parent-edit"]);
    expect(() =>
      selectCases(data.cases, "baseline", "cuso", "studio-square-product"),
    ).toThrow();
  });
  it("plans seven Studio briefs and three owned Cuso layouts with a linked edit", async () => {
    const { cases } = await casesFile();
    const picks = selectCases(cases, "brand-10", "all");
    expect(picks).toHaveLength(10);
    expect(picks.filter((c) => c.surface === "studio-chat")).toHaveLength(7);
    for (const c of picks.filter((c) => c.surface === "cuso")) {
      expect(c.references.map((r) => r.role)).toEqual(["layout", "logo"]);
      for (const r of c.references)
        if ("file" in r)
          expect((await sharp(join(fixtures, r.file)).metadata()).format).toBe(
            "png",
          );
    }
    const edit = picks.find((c) => c.expected.parent)!;
    expect(
      selectCases(cases, "brand-10", "all", edit.id).map((c) => c.id),
    ).toEqual([edit.expected.parent, edit.id]);
  });
  it.each([
    { responseFormat: undefined, tools: undefined, expectedCap: 2048 },
    {
      responseFormat: undefined,
      tools: [{ name: "generate_image" }],
      expectedCap: 4096,
    },
    {
      responseFormat: { schema: { properties: { craftDefects: {} } } },
      expectedCap: 4000,
    },
  ])(
    "meters the actual output limit and settles provider billing ($expectedCap tokens)",
    async ({ responseFormat, tools, expectedCap }) => {
      const path = join(await folder(), "meter.db");
      const db = ledger(path);
      db.prepare("INSERT INTO active VALUES (?)").run("fixture");
      await writeFile(
        path + ".prices",
        JSON.stringify({ model: { input: 0.00001, output: 0.00001 } }),
      );
      const previous = globalThis.fetch;
      globalThis.fetch = async () =>
        new Response(
          'data: {"type":"finish","providerMetadata":{"gateway":{"cost":"0.003"}}}\n\ndata: [DONE]\n',
        );
      const restore = installMeter(path, 0.1);
      try {
        await fetch("https://ai-gateway.vercel.sh/v4/ai/language-model", {
          method: "POST",
          headers: {
            "ai-language-model-id": "model",
            "ai-gateway-auth-method": "oidc",
            authorization: "Bearer test-only",
          },
          body: JSON.stringify({
            maxOutputTokens: 5000,
            responseFormat,
            tools,
          }),
        });
        const row = db.prepare("SELECT micros,payload FROM request").get();
        expect(row?.micros).toBe(3000);
        expect(JSON.parse(String(row?.payload))).toMatchObject({
          authMethod: "oidc",
          gatewayCostUsd: 0.003,
          outputTokenCap: expectedCap,
        });
        expect(row?.payload).not.toContain("test-only");
      } finally {
        restore();
        globalThis.fetch = previous;
        db.close();
      }
    },
  );
  it("meters the provider frame before rounding user credits", async () => {
    const prices = await catalogFalPrices();
    expect(prices["fal-ai/gemini-3-pro-image-preview/edit"]).toEqual({
      '["1K",null,null]': 0.15,
      '["2K",null,null]': 0.15,
    });
    expect(prices["bytedance/seedream/v5/pro/edit"]["[null,1024,1024]"]).toBe(
      0.0675,
    );
    expect(
      prices["bytedance/seedream/v5/pro/edit"]["[null,4096,4096]"],
    ).toBeUndefined();
    expect(prices["meta/muse-image/edit"]["[null,null,null]"]).toBe(0.01);
    expect(prices["google/nano-banana-2.1/edit"]["[null,null,null]"]).toBe(
      0.08,
    );
  });
  it("preserves exact case, punctuation, ordering and unexpected text", () => {
    expect(
      exactText(
        ["Go Light.", "Stay WILD!"],
        ["Go Light.", "Stay wild!"],
        false,
      ),
    ).toBe(false);
    expect(exactText(["A", "B"], ["B", "A"], false)).toBe(false);
    expect(exactText(["A", "B"], ["A", "extra", "B"], false)).toBe(false);
    expect(exactText([], ["surprise"], true)).toBe(false);
    expect(exactText([], [], true)).toBe(true);
  });
  it("atomically reserves across processes and redacts signed payloads", async () => {
    const path = join(await folder(), "meter.db");
    const a = ledger(path),
      b = ledger(path);
    try {
      reserve(a, 0.2, "case", "first", 0.15, {
        image_urls: ["https://example.test/a?token=private"],
      });
      expect(() => reserve(b, 0.2, "case", "retry", 0.06, {})).toThrow(
        "budget",
      );
      expect(a.prepare("SELECT count(*) AS n FROM request").get()?.n).toBe(1);
      expect(
        JSON.stringify(a.prepare("SELECT payload FROM request").get()),
      ).not.toContain("private");
      expect(
        sanitize({
          Authorization: "Bearer private",
          headers: {},
          label: "Key private",
        }),
      ).toEqual({ label: "[credential]" });
    } finally {
      a.close();
      b.close();
    }
  });
  it("meters each fal attempt before forwarding and captures ordered reference identities", async () => {
    const path = join(await folder(), "meter.db");
    const db = ledger(path);
    db.prepare("INSERT INTO active VALUES (?)").run("fixture");
    await writeFile(
      path + ".fal",
      JSON.stringify({ "fixture/model": { "[null,null,null]": 0.1 } }),
    );
    const previous = globalThis.fetch;
    let sends = 0;
    globalThis.fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === "/storage/upload/initiate")
        return Response.json({
          file_url: "https://cdn.fal.media/file",
          upload_url: "https://cdn.fal.media/upload?secret=one",
        });
      if (url.hostname === "queue.fal.run") sends++;
      return Response.json({});
    };
    const restore = installMeter(path, 0.1);
    try {
      await fetch("https://rest.alpha.fal.ai/storage/upload/initiate", {
        method: "POST",
        body: JSON.stringify({ file_name: "fixture.png" }),
      });
      await fetch("https://cdn.fal.media/upload?secret=one", {
        method: "PUT",
        body: "illustration",
      });
      const send = () =>
        fetch("https://queue.fal.run/fixture/model", {
          method: "POST",
          body: JSON.stringify({ image_urls: ["https://cdn.fal.media/file"] }),
        });
      for (const extra of [
        { num_images: 2 },
        { resolution: "4K" },
        { image_size: "auto" },
      ]) {
        await expect(
          fetch("https://queue.fal.run/fixture/model", {
            method: "POST",
            body: JSON.stringify(extra),
          }),
        ).rejects.toThrow("Unpriced fal request");
      }
      await send();
      await expect(send()).rejects.toThrow("budget");
      expect(sends).toBe(1);
      expect(
        JSON.parse(
          String(db.prepare("SELECT payload FROM request").get()?.payload),
        ),
      ).toMatchObject({
        references: [{ name: "fixture.png", sha256: hash("illustration") }],
      });
    } finally {
      restore();
      globalThis.fetch = previous;
      db.close();
    }
  });
  it("rejects a solid PNG and missing route evidence; replays reports without a provider", async () => {
    const root = await folder();
    const c = (await casesFile()).cases[0];
    const dir = join(root, c.id);
    await mkdir(dir);
    const ref = await readFile(join(fixtures, "sku-fern.png"));
    await writeFile(join(dir, "ref.png"), ref);
    await sharp({
      create: { width: 256, height: 256, channels: 3, background: "red" },
    })
      .png()
      .toFile(join(dir, "job-source.png"));
    const r: Evidence = {
      case: c,
      sha: "unit",
      mode: "live",
      status: "completed",
      entryPoint: entryPoints[c.surface],
      references: [
        { role: "sku", file: "ref.png", hash: hash(ref), id: "sku" },
      ],
      artifacts: [{ role: "source", file: "job-source.png" }],
      jobs: [],
      tools: [],
      events: [],
      provider: [],
      finalJobId: "job",
    };
    expect(
      (await inspect(r, dir)).filter((x) => !x.pass).map((x) => x.name),
    ).toContain("source non-stub");
    await writeFile(join(dir, "result.json"), JSON.stringify(r));
    await writeFile(join(root, "run.json"), JSON.stringify({ cases: [c.id] }));
    await renderRun(root);
    await compare(root, root, join(root, "ab.html"));
    expect(await readFile(join(root, "report.html"), "utf8")).toContain(
      "data:image/jpeg;base64,",
    );
    expect(await readFile(join(root, "ab.html"), "utf8")).toContain(
      "verdicts.json",
    );
  }, 180000);
});
