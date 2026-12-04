/**
 * From the repo root on mini-dev:
 * HEAVY_RUN_PRIORITY=high heavy-run pnpm --filter @sokosumi/core exec node scripts/bench-fal-settlement.mts
 *
 * Install dependencies and generate Prisma first. For a before/after comparison,
 * copy this script, its Vitest config and its test to the same paths in a
 * checkout of the baseline commit. Run the same command in both checkouts.
 */
import { execFile, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { crc32, deflateSync } from "node:zlib";

const MIB = 1024 ** 2;
const PNG_SIZES = [2, 24];

function pngChunk(kind: string, data: Buffer): Buffer {
  const name = Buffer.from(kind);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(name)));
  return Buffer.concat([length, name, data, crc]);
}

async function serve(directory: string) {
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const header = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", ihdr),
  ]);
  const pixels = pngChunk("IDAT", deflateSync(Buffer.from([0, 24, 52, 86])));
  const end = pngChunk("IEND", Buffer.alloc(0));
  for (const size of PNG_SIZES) {
    const padding =
      size * MIB - header.length - pixels.length - end.length - 12;
    await writeFile(join(directory, `${size}.png`), [
      header,
      pngChunk("sTUd", Buffer.alloc(padding)),
      pixels,
      end,
    ]);
  }

  function blobFile(store: string, pathname: string): string {
    return join(
      directory,
      createHash("sha256")
        .update(store)
        .update("\0")
        .update(pathname)
        .digest("hex"),
    );
  }

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const pathname = url.searchParams.get("pathname") ?? "";
      const store = String(request.headers["x-vercel-blob-store-id"]);
      if (request.method === "PUT" || url.pathname === "/rename") {
        const file = blobFile(store, pathname);
        if (request.method === "PUT") {
          await pipeline(request, createWriteStream(file));
        } else {
          await rename(
            blobFile(store, url.searchParams.get("fromUrl") ?? ""),
            file,
          );
        }
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            pathname,
            url: `https://blob.invalid/${pathname}`,
            downloadUrl: `https://blob.invalid/${pathname}`,
            contentType: "image/png",
            etag: '"fixture"',
          }),
        );
        return;
      }

      const cdn = /^\/cdn\/(2|24)\.png$/.exec(url.pathname);
      const file = cdn?.[1]
        ? join(directory, `${cdn[1]}.png`)
        : blobFile(url.pathname === "/studio" ? "studio" : "drive", pathname);
      const { size } = await stat(file);
      response.writeHead(200, {
        "content-length": size,
        "content-type": "image/png",
      });
      if (request.method !== "HEAD") {
        for await (const chunk of createReadStream(file, {
          highWaterMark: 64 * 1024,
        })) {
          if (!response.write(chunk)) await once(response, "drain");
          await sleep(1);
        }
      }
      response.end();
    })().catch((error: unknown) => {
      if (response.headersSent) response.destroy();
      else response.writeHead(500).end(String(error));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Loopback server failed to bind");
  process.send?.(`http://127.0.0.1:${address.port}`);
}

interface Measurement {
  heapUsed: number;
  rss: number;
  arrayBuffers: number;
}

async function measure() {
  const directory = await mkdtemp(join(tmpdir(), "fal-settlement-memory-"));
  const server = fork(fileURLToPath(import.meta.url), ["serve", directory]);
  const exited = once(server, "exit");
  try {
    const origin = await Promise.race([
      once(server, "message").then(([message]) => String(message)),
      exited.then(() => {
        throw new Error("Loopback server exited before listening");
      }),
    ]);
    const results = [];
    for (const size of PNG_SIZES) {
      const samples: Array<{ peak: Measurement; rise: Measurement }> = [];
      for (let trial = 0; trial < 3; trial += 1) {
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [
            "--expose-gc",
            "node_modules/vitest/vitest.mjs",
            "run",
            "--config",
            "scripts/bench-fal-settlement.vitest.config.mts",
          ],
          {
            env: {
              ...process.env,
              FAL_BENCH_ORIGIN: origin,
              FAL_BENCH_MIB: String(size),
            },
          },
        );
        const report = stdout.match(/FAL_SETTLEMENT_MEMORY (\{[^\n]+\})/);
        if (!report?.[1])
          throw new Error(`Missing benchmark measurement\n${stdout}`);
        samples.push(JSON.parse(report[1]));
      }
      function median(kind: "peak" | "rise", metric: keyof Measurement) {
        const sorted = samples
          .map((sample) => sample[kind][metric])
          .sort((a, b) => a - b);
        return (sorted[1]! / MIB).toFixed(2);
      }
      results.push({
        "PNG (MiB)": size,
        "Peak heap (MiB)": median("peak", "heapUsed"),
        "Peak RSS (MiB)": median("peak", "rss"),
        "RSS rise (MiB)": median("rise", "rss"),
        "Heap rise (MiB)": median("rise", "heapUsed"),
        "ArrayBuffer rise (MiB)": median("rise", "arrayBuffers"),
      });
    }
    console.table(results);
  } finally {
    server.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[2] === "serve" && process.argv[3])
  await serve(process.argv[3]);
else await measure();
