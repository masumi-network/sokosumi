import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { hash, sanitize } from "./studio-image-evals-data.mjs";

export const meteredImageModels = [
  "gemini-pro",
  "ideogram-v3",
  "recraft-v4-1-text-to-vector",
  "muse-image",
  "mai-image-2-7",
  "gpt-image-2-6",
  "seedream-5-pro",
  "nano-banana-2-1",
] as const;

// Loaded only into the local runner and its dedicated Eve process.
export function reserve(
  db: DatabaseSync,
  cap: number,
  caseId: string,
  model: string,
  usd: number,
  payload: unknown,
) {
  if (!Number.isFinite(usd) || usd <= 0)
    throw Error("Provider request has no price");
  db.exec("BEGIN IMMEDIATE");
  try {
    const total = Number(
      db.prepare("SELECT coalesce(sum(micros),0) AS total FROM request").get()
        ?.total,
    );
    const micros = Math.ceil(usd * 1e6);
    if (total + micros > Math.floor(cap * 1e6))
      throw Error("Local visual eval budget exhausted");
    const inserted = db
      .prepare(
        "INSERT INTO request (at,caseId,model,micros,payload) VALUES (?,?,?,?,?)",
      )
      .run(
        Date.now(),
        caseId,
        model,
        micros,
        JSON.stringify(sanitize(payload)),
      );
    db.exec("COMMIT");
    return inserted.lastInsertRowid;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function ledger(path: string) {
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA busy_timeout=10000; CREATE TABLE IF NOT EXISTS request(at INTEGER,caseId TEXT,model TEXT,micros INTEGER,payload TEXT); CREATE TABLE IF NOT EXISTS active(id TEXT)",
  );
  return db;
}
export function installMeter(path: string, cap: number) {
  if (process.env.VERCEL || !Number.isFinite(cap) || cap <= 0)
    throw Error("Invalid local budget");
  const db = ledger(path);
  const original = globalThis.fetch;
  const submittedRefs = new Map<string, { name: string; sha256?: string }>();
  const uploads = new Map<string, { name: string; sha256?: string }>();
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (
      url.hostname === "local-evals-stand-in.public.blob.vercel-storage.com"
    ) {
      const { readLocalBlob, writeLocalBlob } = await import(
        "@/lib/evals/local-blob"
      );
      if (method === "PUT") {
        const req = new Request(input, init);
        const stored = await writeLocalBlob(
          url.href,
          new Uint8Array(await req.arrayBuffer()),
          req.headers.get("content-type"),
        );
        return Response.json(stored);
      }
      const blob = await readLocalBlob(url.href);
      return blob
        ? new Response(new Uint8Array(blob.bytes), {
            headers: { "content-type": blob.contentType },
          })
        : new Response(null, { status: 404 });
    }
    if (
      url.hostname === "rest.alpha.fal.ai" &&
      url.pathname === "/storage/upload/initiate" &&
      method === "POST"
    ) {
      const request = new Request(
        input instanceof Request ? input.clone() : input,
        init,
      );
      const { file_name } = await request.json();
      const response = await original(input, init);
      if (response.ok) {
        const { file_url, upload_url } = await response.clone().json();
        if (
          typeof file_url === "string" &&
          typeof upload_url === "string" &&
          typeof file_name === "string"
        ) {
          const ref = { name: file_name };
          submittedRefs.set(file_url, ref);
          uploads.set(upload_url, ref);
        }
      }
      return response;
    }
    const uploaded = uploads.get(url.href);
    if (uploaded && method === "PUT") {
      const request = new Request(
        input instanceof Request ? input.clone() : input,
        init,
      );
      uploaded.sha256 = hash(Buffer.from(await request.arrayBuffer()));
      return original(input, init);
    }
    const gateway = url.hostname === "ai-gateway.vercel.sh";
    const fal = url.hostname === "queue.fal.run";
    if (method === "POST" && (gateway || fal)) {
      const req = new Request(
        input instanceof Request ? input.clone() : input,
        init,
      );
      const body = await req.json();
      const caseId = db.prepare("SELECT id FROM active").get()?.id;
      if (typeof caseId !== "string")
        throw Error("No case authorized a provider call");
      if (gateway) {
        if (!url.pathname.endsWith("/language-model"))
          throw Error("Unpriced Gateway operation");
        const model = req.headers.get("ai-language-model-id") ?? "";
        const prices = JSON.parse(readFileSync(path + ".prices", "utf8"))[
          model
        ];
        if (!prices) throw Error("Unpriced Gateway model");
        // Structured visual grading needs room for six reasons and the defect audit.
        const limit = body.responseFormat?.schema?.properties?.craftDefects
          ? 4000
          : 2048;
        const output = Math.min(limit, body.maxOutputTokens ?? limit);
        body.maxOutputTokens = output;
        let images = 0;
        const text = JSON.stringify(body, (k, v) => {
          if (k === "data" && typeof v === "string" && v.length > 1024) {
            images++;
            return "";
          }
          return v;
        });
        // Bytes upper-bound text tokens. Reserve image blocks separately and
        // use the largest advertised input/cache price for the whole prompt.
        const usd =
          (Buffer.byteLength(text) + images * 16384 + 2048) * prices.input +
          output * prices.output;
        const row = reserve(db, cap, caseId, model, usd, {
          authMethod:
            req.headers.get("ai-gateway-auth-method") === "oidc"
              ? "oidc"
              : "api-key",
          outputTokenCap: output,
          images,
        });
        const headers = new Headers(req.headers);
        headers.delete("content-length");
        const response = await original(req.url, {
          method,
          headers,
          body: JSON.stringify(body),
          signal: req.signal,
          redirect: "error",
        });
        if (!response.ok || !response.body) return response;
        // A completed Gateway response can settle its own reservation. Missing
        // or unparseable billing metadata keeps the full conservative hold.
        const observed = response.clone();
        const settle = async () => {
          const wire = await observed.text();
          const frames = wire.startsWith("{")
            ? [wire]
            : wire
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trim());
          for (const frame of frames) {
            if (!frame.startsWith("{")) continue;
            const event = JSON.parse(frame);
            if (event.type && event.type !== "finish") continue;
            const cost = Number(event.providerMetadata?.gateway?.cost);
            if (!Number.isFinite(cost) || cost <= 0) continue;
            db.prepare(
              "UPDATE request SET micros=?,payload=json_set(payload,'$.reservedMicros',micros,'$.gatewayCostUsd',?) WHERE rowid=?",
            ).run(Math.ceil(cost * 1e6), cost, row);
            break;
          }
        };
        // Await consumption only in this offline-oriented harness so the last
        // request is settled before a new case opens or its ledger closes.
        await settle().catch(() => {});
        return response;
      }
      const endpoint = url.pathname.slice(1);
      const prices = JSON.parse(readFileSync(path + ".fal", "utf8"));
      if (
        !Object.hasOwn(prices, endpoint) ||
        (body.num_images ?? 1) !== 1 ||
        body.resolution === "4K"
      )
        throw Error("Unpriced fal request");
      const urls: string[] =
        body.image_urls ?? (body.image_url ? [body.image_url] : []);
      reserve(db, cap, caseId, endpoint, prices[endpoint], {
        ...body,
        references: urls.map(
          (u) => submittedRefs.get(u) ?? { name: "unresolved" },
        ),
      });
      return original(input, init);
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    const falStorage =
      url.hostname.endsWith(".fal.media") ||
      url.hostname.endsWith(".fal.ai") ||
      url.hostname === "fal.media" ||
      url.hostname.endsWith(".fal.run");
    if (!local && !gateway && !falStorage)
      throw Error("Unexpected external host in visual evaluation");
    return original(input, init);
  };
  return () => {
    globalThis.fetch = original;
    db.close();
  };
}
if (process.env.STUDIO_VISUAL_EVAL_LEDGER) {
  installMeter(
    process.env.STUDIO_VISUAL_EVAL_LEDGER,
    Number(process.env.STUDIO_VISUAL_EVAL_CAP),
  );
  if (process.env.STUDIO_VISUAL_EVAL_GATEWAY_AUTH === "oidc") {
    // Eve dev otherwise selects its interactive login broker ahead of the
    // SDK's project OIDC credential. Only the isolated eval worker sets this.
    const { createGateway } = await import("ai");
    globalThis.AI_SDK_DEFAULT_PROVIDER = createGateway({
      fetch: globalThis.fetch,
    });
  }
}
