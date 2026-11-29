import { mkdtemp, rm } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isVercelBlobPublicHost } from "@sokosumi/utils";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createBlobUploadGrant } from "../blob-upload-grant";
import { get, LOCAL_BLOB_HOST, list, put } from "./local-blob";
import { installEvalOutboundGuard, outboundAttempts } from "./outbound-guard";

vi.mock("@vercel/blob", () => import("./local-blob"));
vi.mock("@/lib/evlog", () => ({ attachUploadToLogger: vi.fn() }));

let dir: string;
const transport = vi.fn(async () => {
  throw new Error("network is disabled in this test");
});
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "local-blob-upload-"));
  vi.stubEnv("EVAL_LOCAL_BLOB_DIR", dir);
  vi.stubGlobal("fetch", transport);
  installEvalOutboundGuard("enforce");
});
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it("uploads a new document with the PUT grant Core returns, and reads it back", async () => {
  const grant = await createBlobUploadGrant({
    pathname: "drive/example/notes.txt",
    contentType: "text/plain",
    access: "private",
    token: "test-only",
    addRandomSuffix: false,
    maximumSizeInBytes: 15,
    maxSizeBytes: 15,
  });
  const response = await fetch(grant.uploadUrl, {
    method: grant.method,
    headers: grant.headers,
    body: "Thursday notes",
  });
  expect(transport).not.toHaveBeenCalled();
  expect(response.ok).toBe(true);
  const stored = await get(grant.pathname);
  expect(stored?.blob.contentType).toBe("text/plain");
  expect(await new Response(stored?.stream).text()).toBe("Thursday notes");
});

it("refuses an upload outside its grant, as Core's Blob grant would", async () => {
  const grantFor = (pathname: string) =>
    createBlobUploadGrant({
      pathname,
      contentType: "text/plain",
      access: "private",
      token: "test-only",
      addRandomSuffix: false,
      maximumSizeInBytes: 5,
      maxSizeBytes: 5,
    });
  const send = (url: string, body: string, contentType = "text/plain") =>
    fetch(url, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body,
    });
  // No grant at all, or one written for another file.
  expect(
    (await send(`https://${LOCAL_BLOB_HOST}/drive/x.txt`, "x")).status,
  ).toBe(403);
  const other = await grantFor("drive/example/a.txt");
  expect(
    (await send(other.uploadUrl.replace("/a.txt", "/b.txt"), "x")).status,
  ).toBe(403);
  // Too large, or a content type the grant does not allow.
  expect(
    (await send((await grantFor("drive/example/c.txt")).uploadUrl, "too long"))
      .status,
  ).toBe(400);
  expect(
    (
      await send(
        (
          await grantFor("drive/example/d.txt")
        ).uploadUrl,
        "x",
        "image/png",
      )
    ).status,
  ).toBe(400);
  // Within its grant it writes once; the grant is spent and no overwrite.
  const grant = await grantFor("drive/example/e.txt");
  expect((await send(grant.uploadUrl, "first")).status).toBe(200);
  expect((await send(grant.uploadUrl, "again")).status).toBe(403);
  expect(
    (await send((await grantFor("drive/example/e.txt")).uploadUrl, "third"))
      .status,
  ).toBe(400);
  expect(transport).not.toHaveBeenCalled();
});

it("gives files a URL Core accepts as a Drive file, served from disk", async () => {
  const stored = await put("drive/example/chart.png", "png", {
    contentType: "image/png",
  });
  expect(isVercelBlobPublicHost(new URL(stored.url).hostname)).toBe(true);
  expect(await (await fetch(stored.url)).text()).toBe("png");
  expect(transport).not.toHaveBeenCalled();
});

it("answers a node https download of a stand-in URL from disk", async () => {
  const stored = await put("drive/example/photo.png", "photo", {
    contentType: "image/png",
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const text = await new Promise<string>((resolve, reject) => {
    https
      .get(stored.url, (response) => {
        let data = "";
        response.on("data", (chunk) => {
          data += chunk;
        });
        response.on("end", () => resolve(data));
      })
      .on("error", reject);
  });
  expect(text).toBe("photo");
  expect(outboundAttempts()).toEqual([]);
});

it("lists an owner's file that happens to end in .meta.json", async () => {
  const pathname = "drive/example/invoice.meta.json";
  await put(pathname, '{"revision":2}', { contentType: "application/json" });
  const files = await list({ prefix: "drive/example/" });
  expect(files.blobs.map((file) => file.pathname)).toContain(pathname);
});

it("refuses POST on a PUT upload grant through both fetch and the loopback https transport", async () => {
  const grant = await createBlobUploadGrant({
    pathname: "drive/example/put-only.txt",
    contentType: "text/plain",
    access: "private",
    token: "test-only",
    addRandomSuffix: false,
    maximumSizeInBytes: 32,
    maxSizeBytes: 32,
  });
  expect(grant.method).toBe("PUT");

  const viaFetch = await fetch(grant.uploadUrl, {
    method: "POST",
    headers: grant.headers,
    body: "wrong method",
  });
  expect(viaFetch.status).toBe(405);
  expect(await get(grant.pathname)).toBeNull();

  await new Promise((resolve) => setTimeout(resolve, 50));
  const viaHttpsStatus = await new Promise<number>((resolve, reject) => {
    const req = https.request(
      grant.uploadUrl,
      { method: "POST", headers: grant.headers },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    req.on("error", reject);
    req.end("wrong method via https");
  });
  expect(viaHttpsStatus).toBe(405);
  expect(await get(grant.pathname)).toBeNull();

  // Neither rejected POST spent the grant; the granted PUT still succeeds.
  const viaPut = await fetch(grant.uploadUrl, {
    method: "PUT",
    headers: grant.headers,
    body: "put works",
  });
  expect(viaPut.status).toBe(200);
  const stored = await get(grant.pathname);
  expect(await new Response(stored?.stream).text()).toBe("put works");
  expect(transport).not.toHaveBeenCalled();
  expect(outboundAttempts()).toEqual([]);
});
