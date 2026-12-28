import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test, vi } from "vitest";
import { AuthManager } from "../../src/auth/auth-manager.js";
import { type CliDependencies, runCli } from "../../src/cli/index.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const API = ["--api-url", "https://fixture.invalid"];
const CORE = "https://fixture.invalid/v1/admin/soko-bots/bot-1";
const UPLOAD_URL =
  "https://store.public.blob.vercel-storage.com/drive/organizations/org-1/Content%20Studio/better.mp4?vercel-blob-delegation=x";

interface Call {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}

async function video(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sokosumi-post-as-bot-"));
  const path = join(dir, "better.mp4");
  await writeFile(path, "mp4 bytes");
  return path;
}

function fixture(postStatus = 200) {
  const output: string[] = [];
  const calls: Call[] = [];
  const deps: CliDependencies = {
    env: { SOKOSUMI_AUTH_TOKEN: "fixture-token" },
    authManager: new AuthManager({
      credentialStore: { read: () => null, write() {}, clear() {} },
      apiKeyStore: { read: () => null, write() {}, clear() {} },
    }),
    stdout: { write: (value) => output.push(value) },
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body;
      calls.push({
        method: init?.method ?? "GET",
        url,
        authorization: new Headers(init?.headers).get("Authorization"),
        body:
          typeof body === "string"
            ? JSON.parse(body)
            : body instanceof Uint8Array
              ? Buffer.from(body).toString("utf8")
              : body,
      });
      if (url === `${CORE}/files`)
        return Response.json({
          data: {
            uploadUrl: UPLOAD_URL,
            pathname: "drive/organizations/org-1/Content Studio/better.mp4",
            headers: { "Content-Type": "video/mp4" },
          },
        });
      if (url === `${CORE}/files/finalize`)
        return Response.json({ data: { resourceId: "file-1" } });
      if (url.startsWith(CORE))
        return postStatus === 200
          ? Response.json({
              data: { message: { id: "message-1" }, replayed: false },
            })
          : Response.json(
              { error: { message: "Chat not found" } },
              { status: postStatus },
            );
      return Response.json({ url: UPLOAD_URL });
    },
  );
  return { deps, output, calls };
}

test("cmo-review post-as-bot uploads the file to Blob, finalizes it, then posts with its id", async () => {
  const path = await video();
  const f = fixture();
  await runCli(
    [
      ...API,
      "cmo-review",
      "post-as-bot",
      "bot-1",
      "room-1",
      "--input-json",
      JSON.stringify({ content: "Here is the better video.", file: path }),
    ],
    f.deps,
  );
  const [upload, put, finalize, post] = f.calls;
  assert.deepEqual(upload, {
    method: "POST",
    url: `${CORE}/files`,
    authorization: "Bearer fixture-token",
    body: {
      filename: "better.mp4",
      contentType: "application/octet-stream",
      size: 9,
    },
  });
  // The Core token never goes to Blob.
  assert.deepEqual(put, {
    method: "PUT",
    url: UPLOAD_URL,
    authorization: null,
    body: "mp4 bytes",
  });
  assert.deepEqual(finalize?.body, {
    pathname: "drive/organizations/org-1/Content Studio/better.mp4",
  });
  assert.equal(post?.url, `${CORE}/chats/room-1/messages`);
  const sent = post?.body as Record<string, string>;
  assert.equal(sent.content, "Here is the better video.");
  assert.equal(sent.fileId, "file-1");
  assert.match(sent.operationId ?? "", /^cli-[0-9a-f]{32}$/);
  assert.ok(sent.reason);
  assert.equal(f.calls.length, 4);
  assert.deepEqual(JSON.parse(f.output.join("")), {
    data: { message: { id: "message-1" }, replayed: false },
  });
});

test("cmo-review post-as-bot derives the same operationId for the same message", async () => {
  const ids: string[] = [];
  for (let run = 0; run < 2; run += 1) {
    const f = fixture();
    await runCli(
      [
        ...API,
        "cmo-review",
        "post-as-bot",
        "bot-1",
        "room-1",
        "--input-json",
        '{"content":"Hello","fileId":"file-9"}',
      ],
      f.deps,
    );
    assert.equal(f.calls.length, 1);
    const body = f.calls[0]?.body as Record<string, string>;
    assert.equal(body.fileId, "file-9");
    ids.push(body.operationId ?? "");
    vi.restoreAllMocks();
  }
  assert.equal(ids[0], ids[1]);
});

test("cmo-review post-as-bot names the uploaded file id when posting fails", async () => {
  const f = fixture(404);
  await assert.rejects(
    () =>
      video().then((path) =>
        runCli(
          [
            ...API,
            "cmo-review",
            "post-as-bot",
            "bot-1",
            "room-1",
            "--input-json",
            JSON.stringify({ content: "Hi", file: path }),
          ],
          f.deps,
        ),
      ),
    /file file-1, but posting failed.*"fileId":"file-1"/,
  );
});

test("cmo-review post-as-bot needs content and refuses file with fileId", async () => {
  const f = fixture();
  await assert.rejects(
    () =>
      runCli(
        [
          ...API,
          "cmo-review",
          "post-as-bot",
          "bot-1",
          "room-1",
          "--input-json",
          "{}",
        ],
        f.deps,
      ),
    /"content" is required/,
  );
  await assert.rejects(
    () =>
      runCli(
        [
          ...API,
          "cmo-review",
          "post-as-bot",
          "bot-1",
          "room-1",
          "--input-json",
          '{"content":"x","file":"/tmp/a.mp4","fileId":"f"}',
        ],
        f.deps,
      ),
    /not both/,
  );
  assert.equal(f.calls.length, 0);
});
