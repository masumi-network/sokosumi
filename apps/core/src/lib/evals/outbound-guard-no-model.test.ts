import { mkdtemp, rm } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { issueSignedToken, presignUrl, put } from "./local-blob";
import {
  EvalOutboundCallError,
  installEvalOutboundGuard,
  outboundAllowed,
  outboundAttempts,
} from "./outbound-guard";

// Its own file: the guard installs once per process, and B2 installs it
// with the model hosts off.
describe("the outbound guard for a no-model run (B2)", () => {
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      sent.push(String(input));
      return new Response("ok");
    }),
  );
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => vi.unstubAllGlobals());

  it("refuses and counts model hosts and remote Blob stores too; this machine stays open", async () => {
    vi.stubEnv("EVAL_BLOB_STORE_ID", "AbCd");
    installEvalOutboundGuard("enforce", undefined, { modelHosts: false });
    for (const host of [
      "api.openai.com",
      "auth.openai.com",
      "ai-gateway.vercel.sh",
      "vercel.com",
      "abcd.public.blob.vercel-storage.com",
      "abcd.private.blob.vercel-storage.com",
    ])
      expect(outboundAllowed(host), host).toBe(false);
    expect(outboundAllowed("localhost")).toBe(true);

    await expect(
      fetch("https://ai-gateway.vercel.sh/v1/chat/completions"),
    ).rejects.toBeInstanceOf(EvalOutboundCallError);
    // A caller that swallows the refusal still leaves the attempt counted.
    await fetch("https://api.openai.com/v1/responses").catch(() => undefined);
    // Even with EVAL_BLOB_STORE_ID and a matching token, remote Blob is refused and counted.
    await expect(
      fetch("https://abcd.public.blob.vercel-storage.com/drive/a.pdf"),
    ).rejects.toBeInstanceOf(EvalOutboundCallError);
    await expect(
      fetch("https://vercel.com/api/blob/drive/a.pdf", {
        headers: { authorization: "Bearer vercel_blob_rw_abcd_secret" },
      }),
    ).rejects.toBeInstanceOf(EvalOutboundCallError);
    expect(() =>
      https.request("https://abcd.private.blob.vercel-storage.com/drive/a.pdf"),
    ).toThrow(EvalOutboundCallError);
    await fetch("http://localhost:3001/health");

    expect(outboundAttempts().map((attempt) => attempt.host)).toEqual([
      "ai-gateway.vercel.sh",
      "api.openai.com",
      "abcd.public.blob.vercel-storage.com",
      "vercel.com",
      "abcd.private.blob.vercel-storage.com",
    ]);
    expect(sent).toEqual(["http://localhost:3001/health"]);
  });

  // After the test above installed the guard with modelHosts: false.
  it("answers the on-disk Blob stand-in from disk with zero outbound attempts", async () => {
    const store = await mkdtemp(join(tmpdir(), "guard-b2-blob-"));
    vi.stubEnv("EVAL_LOCAL_BLOB_DIR", store);
    const attemptsBefore = outboundAttempts().length;
    const sentBefore = sent.length;
    try {
      const seeded = await put("drive/b2.txt", "hello b2", {
        contentType: "text/plain",
      });
      expect(await (await fetch(seeded.url)).text()).toBe("hello b2");

      const token = await issueSignedToken({ pathname: "drive/upload.txt" });
      const { presignedUrl } = await presignUrl(token, {
        pathname: "drive/upload.txt",
        operation: "put",
        allowedContentTypes: ["text/plain"],
      });
      const uploaded = await fetch(presignedUrl, {
        method: "PUT",
        headers: { "content-type": "text/plain" },
        body: "written locally",
      });
      expect(uploaded.status).toBe(200);
      const saved = (await uploaded.json()) as { url: string };
      expect(await (await fetch(saved.url)).text()).toBe("written locally");
      expect(outboundAttempts().length).toBe(attemptsBefore);
      expect(sent.length).toBe(sentBefore);
    } finally {
      await rm(store, { recursive: true, force: true });
    }
  });
});
