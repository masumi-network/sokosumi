import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { MainnetScope } from "@/lib/db/network-scope";
import {
  IMAGE_STUDIO_DRIVE_FOLDER,
  ownerDrivePathname,
  studioAssetFileName,
} from "@/services/image-studio-drive.service";
import { settleWithMedia } from "@/services/image-studio-jobs.service";

const fixture = vi.hoisted(() => ({
  origin: process.env.FAL_BENCH_ORIGIN,
  size: Number(process.env.FAL_BENCH_MIB),
  job: {
    id: "",
    projectId: "p",
    workspaceId: "w",
    requestedByUserId: "u",
    prompt: "fal benchmark",
  },
  assetCreate: vi.fn(),
  charge: vi.fn(async () => "benchmark-charge"),
  activate: vi.fn(async () => ({ resourceId: "benchmark-file" })),
  sample: () => {},
}));

vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("@vercel/blob", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@vercel/blob")>();
  return {
    ...sdk,
    put: (...args: Parameters<typeof sdk.put>) => {
      fixture.sample();
      return sdk.put(...args);
    },
    get: async (pathname: string) => {
      const response = await fetch(
        `${fixture.origin}/studio?${new URLSearchParams({ pathname })}`,
      );
      if (!response.ok || !response.body)
        throw new Error("Missing synthetic Studio blob");
      return { statusCode: 200, stream: response.body };
    },
  };
});
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_drive_fixture",
      IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_studio_fixture",
      DATA_ROOM_BLOB_READ_WRITE_TOKEN: undefined,
    }),
  };
});
vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectImageJob: {
      findUnique: vi.fn(async () => ({
        ...fixture.job,
        kind: "GENERATE",
        model: "fal-ai/gemini-3.1-flash-image-preview",
        settings: {},
        status: "QUEUED",
        idempotencyKey: "benchmark",
        chargedCents: 1n,
      })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    projectImageAsset: {
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
      create: fixture.assetCreate,
    },
    adEvent: { create: vi.fn() },
  },
}));
vi.mock("@/lib/db/transaction", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/transaction")>()),
  serializableTransaction: async (run: (tx: unknown) => Promise<unknown>) =>
    run((await import("@/lib/db/prisma")).default),
}));
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: vi.fn(),
  requireProjectAccessForUser: vi.fn(async () => ({
    ...fixture.job,
    organizationId: null,
  })),
}));
vi.mock("@/helpers/task-credits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-credits")>()),
  createTaskEventTransaction: fixture.charge,
}));
vi.mock("@/services/file-catalog.service", () => ({
  reserveDriveUploadResource: vi.fn(),
  activateDriveUploadResource: fixture.activate,
}));
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: vi.fn(),
}));
vi.mock("@/services/ad-eval.service", () => ({ enqueueAdEval: vi.fn() }));
vi.mock("@/services/image-studio-assets.service", () => ({
  readAssetBytes: vi.fn(),
}));

it("samples peak memory from one settlement", async () => {
  const { origin, size, job } = fixture;
  if (!origin || !Number.isInteger(size)) {
    throw new Error("Run this measurement with bench-fal-settlement.mts");
  }
  if (!globalThis.gc) throw new Error("The benchmark worker needs --expose-gc");
  job.id = randomUUID();
  const cdn = "https://v3b.fal.media/files/fixture.png";
  const fetchActual = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    fetchActual(url === cdn ? `${origin}/cdn/${size}.png` : url, options),
  );
  vi.stubEnv("VERCEL_BLOB_API_URL", origin);
  fixture.assetCreate.mockResolvedValue({ id: "benchmark-asset" });
  try {
    // Warm the transport before taking the pre-settlement baseline.
    await fetchActual(`${origin}/cdn/${size}.png`, { method: "HEAD" });
    globalThis.gc();
    const base = process.memoryUsage();
    const peak = { ...base };
    const metrics = ["heapUsed", "rss", "arrayBuffers"] as const;
    fixture.sample = () => {
      const current = process.memoryUsage();
      for (const key of metrics) peak[key] = Math.max(peak[key], current[key]);
    };
    const timer = setInterval(fixture.sample, 1);
    try {
      await settleWithMedia(
        { network: "mainnet" } as MainnetScope,
        job.id,
        cdn,
      );
      fixture.sample();
    } finally {
      clearInterval(timer);
      fixture.sample = () => {};
    }
    const length = size * 1024 ** 2;
    expect(fixture.assetCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ bytes: length, width: 1, height: 1 }),
      }),
    );
    expect(fixture.charge).toHaveBeenCalledTimes(1);
    expect(fixture.activate).toHaveBeenCalledTimes(1);
    const pathname = ownerDrivePathname({
      organizationId: null,
      userId: job.requestedByUserId,
      folder: IMAGE_STUDIO_DRIVE_FOLDER,
      name: studioAssetFileName(job.prompt, job.id, "image/png"),
    });
    const drive = await fetchActual(
      `${origin}/drive?${new URLSearchParams({ pathname })}`,
      { method: "HEAD" },
    );
    expect(Number(drive.headers.get("content-length"))).toBe(length);
    const rise = Object.fromEntries(
      metrics.map((key) => [key, peak[key] - base[key]]),
    );
    console.log("FAL_SETTLEMENT_MEMORY", JSON.stringify({ peak, rise }));
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
