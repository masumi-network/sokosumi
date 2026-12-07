import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { cmoCalendarEntrySchema } from "@sokosumi/soko-bot";
import { convertCentsToCredits, convertCreditsToCents } from "@sokosumi/utils";
import { NoObjectGeneratedError } from "ai";
import { Client as StudioClient } from "eve/client";
import { Hono } from "hono";
import sharp from "sharp";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import { put, readLocalBlob } from "@/lib/evals/local-blob";
import { judgeAdImage } from "@/lib/image-studio/ad-eval-judge";
import { mintAgentGrant } from "@/lib/image-studio/agent-grant";
import {
  findImageModelForEndpoint,
  imageModel,
} from "@/lib/image-studio/catalog";
import { creditsPerImage } from "@/lib/image-studio/image-model";
import {
  CMO_BRAND_LOGO_FILES,
  CMO_BRAND_LOGO_FOLDER,
  readCmoBrandLogo,
} from "@/services/cmo-brand-media.service";
import { advanceCmoMedia } from "@/services/cmo-media-maker.service";
import { saveCusoProjectFile } from "@/services/cuso-project-files.service";
import { readAssetBytes } from "@/services/image-studio-assets.service";
import { reconcileProjectJobs } from "@/services/image-studio-jobs.service";
import {
  type Case,
  type Evidence,
  fixtures,
  hash,
  repo,
  sanitize,
} from "./studio-image-evals-data.mjs";
import { installMeter, ledger } from "./studio-image-evals-meter.mjs";

const mainnet = createNetworkScope("mainnet");

async function seed(
  brand: NonNullable<Case["brand"]>,
  cap: number,
  studio: boolean,
) {
  const id = randomUUID();
  const user = await prisma.user.create({
    data: {
      id,
      name: "Local visual eval",
      email: id + "@example.test",
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  const org = await prisma.organization.create({
    data: {
      id: randomUUID(),
      name: brand.name,
      slug: "visual-" + id,
      members: { create: { userId: user.id, role: "owner" } },
    },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: org.id },
  });
  if (await isEvalWorkspaceNow(prisma, workspace.id))
    throw Error("Real render requires an ordinary workspace");
  const project = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: brand.name,
      studioBrandLook: { colors: brand.colors, fonts: brand.fonts },
      cmoPictureStyle:
        brand.style ??
        "Clean flat print with evergreen ink and cream paper. Use one mint accent.",
    },
  });
  const drive = {
    userId: user.id,
    workspaceId: workspace.id,
    organizationId: org.id,
    projectId: project.id,
  };
  const amount = convertCreditsToCents(Math.ceil(cap * 100));
  await mainnet.netTransactionOnce(
    async (tx) => {
      const transaction = await tx.transaction.create({
        data: { amount, organizationId: org.id },
      });
      await tx.creditBucket.create({
        data: {
          amount,
          sourceTransactionId: transaction.id,
          organizationId: org.id,
        },
      });
    },
    { timeout: 10000 },
  );
  const ids = new Map<string, string>();
  const logo = brand.logo ?? "logo.png";
  const products = brand.products ?? [
    {
      name: "Fern Tin",
      file: "sku-fern.png",
      description: "Mint tin with a leaf mark",
    },
    {
      name: "Ember Tin",
      file: "sku-ember.png",
      description: "Red tin with a diamond mark",
    },
  ];
  for (const name of [
    ...new Set([...products.map((p) => p.file), "mascot.png", logo]),
  ]) {
    const file = await saveCusoProjectFile(
      drive,
      {
        folder: name === logo ? CMO_BRAND_LOGO_FOLDER : "Visual fixtures",
        filename: name === logo ? CMO_BRAND_LOGO_FILES.src + ".png" : name,
      },
      await readFile(join(fixtures, name)),
      "image/png",
    );
    if (!file) throw Error("Could not activate fixture " + name);
    ids.set(name, file);
  }
  await prisma.project.update({
    where: { id: project.id },
    data: {
      studioBrandAssets: [{ id: ids.get("mascot.png")!, name: "mascot.png" }],
    },
  });
  await prisma.projectStudioProductCatalog.create({
    data: {
      projectId: project.id,
      revision: 1,
      products: products.map((product) => ({
        id: randomUUID(),
        name: product.name,
        description: product.description,
        price: "",
        url: null,
        imageUrl: null,
        photo: {
          id: ids.get(product.file)!,
          name: product.file,
        },
      })),
    },
  });
  if (studio) return { drive, ids, cmo: null };
  const activeLogo = await readCmoBrandLogo(project.id);
  if (activeLogo.fileId !== ids.get(logo) || !activeLogo.logo?.length)
    throw Error("Cuso could not read the owned brand logo");
  const bot = await prisma.sokoBot.create({
    data: {
      workspaceId: workspace.id,
      projectId: project.id,
      createdByUserId: user.id,
      name: "Cuso",
      versionId: "cmo-v31",
    },
  });
  const strategy = await prisma.marketingStrategy.create({
    data: {
      projectId: project.id,
      authorSokoBotId: bot.id,
      plan: {},
      approvedAt: new Date(),
      approvedByUserId: user.id,
    },
  });
  const layout = await put(
    "owned/" + id + "/layout.png",
    await readFile(join(fixtures, brand.layout ?? "layout.png")),
    { contentType: "image/png" },
  );
  const ref = await prisma.referenceImage.create({
    data: {
      libraryPath: layout.pathname,
      pathname: layout.pathname,
      width: 480,
      height: 600,
      title: brand.layout ? brand.name + " layout study" : "Leaf study",
      maker: brand.name,
      date: "2026",
      source: "owned fixture",
      credit: brand.name,
      kind: "poster",
      era: "modern",
      description: "A geometric print",
      subjects: brand.layout ? ["editorial layout"] : ["leaf"],
      technique: "flat screen print",
      layout: "Headline at top left, subject below",
      composition:
        "Headline at top left, strong central subject, quiet lower corner",
      lettering: "bold",
      palette: brand.colors,
      mood: ["bright"],
      suits: ["poster"],
      textAmount: "short",
      usable: 5,
    },
  });
  ids.set(brand.layout ?? "layout.png", ref.id);
  return {
    drive,
    ids,
    cmo: {
      cuso: { ...drive, sokoBotId: bot.id, businessName: brand.name },
      strategyId: strategy.id,
      referenceId: ref.id,
    },
  };
}
async function freePort() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const addr = s.address();
  s.close();
  await once(s, "close");
  if (!addr || typeof addr === "string") throw Error("No local port");
  return addr.port;
}
async function priceTables(path: string) {
  const res = await fetch("https://ai-gateway.vercel.sh/v1/models", {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error("Gateway price lookup failed");
  const prices: Record<string, { input: number; output: number }> = {};
  for (const row of (await res.json()).data) {
    if (!row.pricing) continue;
    const input = Math.max(
      ...["input", "input_cache_write", "input_cache_write_1h"].map((k) =>
        Number(row.pricing[k] ?? 0),
      ),
    );
    const output = Number(row.pricing.output);
    if (input > 0 && output > 0) prices[row.id] = { input, output };
  }
  await writeFile(path + ".prices", JSON.stringify(prices));
  const fal: Record<string, number> = {};
  for (const id of [
    "gemini-pro",
    "ideogram-v3",
    "recraft-v4-1-text-to-vector",
    "muse-image",
    "mai-image-2-7",
    "gpt-image-2-6",
  ]) {
    const m = imageModel(id);
    const quote =
      Math.max(
        ...m.resolutions.flatMap((resolution) =>
          m.aspectRatios.map((aspectRatio) =>
            creditsPerImage(m, { aspectRatio, resolution }),
          ),
        ),
      ) / 100;
    for (const ep of [m.generateEndpoint, m.editEndpoint, m.inpaintEndpoint])
      if (ep) fal[ep] = quote;
  }
  await writeFile(path + ".fal", JSON.stringify(fal));
}
export async function judgeSavedImage(
  r: Evidence,
  dir: string,
  caseBrand: NonNullable<Case["brand"]>,
  conciseReasons = false,
) {
  const c = r.case;

  const final =
    r.artifacts.find((a) => a.role === "export") ??
    r.artifacts.find((a) => a.file.startsWith(r.finalJobId + "-source"));
  if (!final) throw Error("Missing judge target");
  const jpeg = async (file: string) =>
    new Uint8Array(
      await sharp(join(dir, file))
        .resize(880, 880, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "white" })
        .jpeg({ quality: 82 })
        .toBuffer(),
    );
  const refs = await Promise.all(
    r.references.map(async (ref) => Buffer.from(await jpeg(ref.file))),
  );
  const refImage = refs.length
    ? new Uint8Array(
        await sharp({
          create: {
            width: 480 * refs.length,
            height: 480,
            channels: 3,
            background: "white",
          },
        })
          .composite(
            await Promise.all(
              refs.map(async (buf, i) => ({
                input: await sharp(buf)
                  .resize(480, 480, {
                    fit: "contain",
                    background: "white",
                  })
                  .toBuffer(),
                left: i * 480,
                top: 0,
              })),
            ),
          )
          .jpeg()
          .toBuffer(),
      )
    : undefined;
  const result = await judgeAdImage({
    image: await jpeg(final.file),
    conciseReasons,
    referenceImage: refImage,
    referencePanels: r.references.length
      ? r.references.map((x) => x.role)
      : undefined,
    finalPrompt: c.prompt,
    brandLook: caseBrand,
    approvedLines: c.expected.lines,
    logoRequested: c.surface === "cuso",
  });
  r.judge = {
    model: result.judgeModel,
    verdict: result.judge,
    latencyMs: result.latencyMs,
    costUsd:
      result.costUsdMicros === null ? null : Number(result.costUsdMicros) / 1e6,
  };
}
export async function liveWorld(
  out: string,
  cap: number,
  brand: Parameters<typeof seed>[0],
  withChat: boolean,
) {
  const api = withChat ? new Hono() : undefined;
  if (api) {
    const { default: grants } = await import(
      "@/routes/image-studio-agent/index"
    );
    const { default: versionedGrants } = await import(
      "@/routes/v1/image-studio-agent/index"
    );
    api.route("/image-studio-agent", grants);
    api.route("/v1/image-studio-agent", versionedGrants);
  }
  const path = join(out, "meter.sqlite");
  await priceTables(path);
  // The actual media preparation service reads Drive over node:https.
  // Route the fixture Blob host to the existing disk-backed loopback server.
  const { installEvalOutboundGuard } = await import(
    "@/lib/evals/outbound-guard"
  );
  installEvalOutboundGuard("record");
  const restore = installMeter(path, cap);
  const db = ledger(path);
  let stopCore: (() => void) | undefined;
  let eve: ChildProcess | undefined;
  function close() {
    if (eve?.pid) {
      try {
        process.kill(-eve.pid, "SIGTERM");
      } catch {}
    }
    stopCore?.();
    restore();
    db.close();
  }
  try {
    const worlds = new Map<string, Awaited<ReturnType<typeof seed>>>();
    let activeStudioDrive:
      | Awaited<ReturnType<typeof seed>>["drive"]
      | undefined;
    let client: StudioClient | undefined;
    const sessions = new Map<
      string,
      ReturnType<StudioClient["sessions"]["attach"]>
    >();
    const parents = new Map<string, { id: string; file: string }>();
    if (api) {
      const server = serve({
        fetch: api.fetch,
        port: 0,
        hostname: "127.0.0.1",
      });
      stopCore = () => {
        server.close();
      };
      if (!server.listening) await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw Error("Core bind failed");
      const port = await freePort();
      const cli = join(repo, "apps/web/node_modules/eve/bin/eve.js");
      const preload = pathToFileURL(
        join(repo, "apps/core/scripts/studio-image-evals-meter.mts"),
      ).href;
      // Eve installs optional dependencies and writes session state beside its agent.
      const eveRoot = join(out, "eve-workspace");
      await mkdir(eveRoot);
      const web = JSON.parse(
        await readFile(join(repo, "apps/web/package.json"), "utf8"),
      );
      await writeFile(
        join(eveRoot, "package.json"),
        JSON.stringify({
          private: true,
          type: "module",
          dependencies: { eve: web.dependencies.eve },
        }),
      );
      await cp(
        join(repo, "apps/web/agents/image-studio/agent"),
        join(eveRoot, "agent"),
        { recursive: true },
      );
      await symlink(
        join(repo, "apps/web/node_modules"),
        join(out, "node_modules"),
        "dir",
      );
      eve = spawn(
        process.execPath,
        [
          cli,
          "dev",
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--no-ui",
          "--logs",
          "none",
        ],
        {
          cwd: eveRoot,
          detached: true,
          stdio: "ignore",
          env: {
            ...process.env,
            CORE_APP_BASE_URL: "http://127.0.0.1:" + address.port,
            STUDIO_VISUAL_EVAL_LEDGER: path,
            STUDIO_VISUAL_EVAL_GATEWAY_AUTH: process.env.AI_GATEWAY_API_KEY
              ? "api-key"
              : "oidc",
            STUDIO_VISUAL_EVAL_CAP: String(cap),
            NODE_OPTIONS:
              (process.env.NODE_OPTIONS ?? "") +
              " --import=" +
              pathToFileURL(createRequire(import.meta.url).resolve("tsx"))
                .href +
              " --import=" +
              preload,
          },
        },
      );
      client = new StudioClient({
        baseUrl: "http://127.0.0.1:" + port,
        auth: {
          bearer: () =>
            mintAgentGrant(
              { ...activeStudioDrive!, audience: "browser" },
              process.env.IMAGE_STUDIO_AGENT_SECRET!,
            ),
        },
      });
      let ready = false;
      for (let i = 0; i < 120; i++) {
        if (eve.exitCode !== null) break;
        try {
          await client.health();
          ready = true;
          break;
        } catch {
          await sleep(1000);
        }
      }
      if (!ready) throw Error("Local Studio Eve service failed to start");
    }
    return {
      close,
      async run(r: Evidence, dir: string, judge: boolean) {
        const c = r.case;
        const caseBrand = c.brand ?? brand;
        const worldKey = c.surface + ":" + caseBrand.name;
        const world =
          worlds.get(worldKey) ??
          (await seed(caseBrand, cap, c.surface === "studio-chat"));
        worlds.set(worldKey, world);
        const { drive, ids } = world;
        if (c.surface === "studio-chat") activeStudioDrive = drive;
        db.prepare("DELETE FROM active").run();
        db.prepare("INSERT INTO active VALUES (?)").run(c.id);
        const began = new Date();
        const parent = c.expected.parent
          ? parents.get(c.expected.parent)
          : undefined;
        const seen = new Set<string>();
        const started = Date.now();
        let postId: string | undefined;
        r.timings = {};
        for (const ref of r.references)
          ref.id = ids.get(ref.file.split("/").at(-1)!);
        try {
          if (c.surface === "studio-chat") {
            if (!client) throw Error("Missing Eve client");
            if (c.expected.parent && !parent)
              throw Error("The requested parent did not deliver");
            const session =
              (c.expected.parent
                ? sessions.get(c.expected.parent)
                : undefined) ?? (await client.sessions.create()).session;
            sessions.set(c.id, session);
            if (parent) {
              r.parentId = parent.id;
              const bytes = await readFile(parent.file);

              await writeFile(join(dir, "parent.png"), bytes);
              r.references.unshift({
                role: "parent",
                id: parent.id,
                file: "parent.png",
                hash: hash(bytes),
              });
            }
            const signal = AbortSignal.timeout(200000);
            const delivery = await session.send(c.prompt, {
              signal,
              ...(parent
                ? { clientContext: "Selected Studio version ID: " + parent.id }
                : {}),
            });
            for await (const ev of delivery.stream({ signal })) {
              if (ev.type === "call.requested")
                r.tools.push(ev.data.capability.name);
              if (
                [
                  "call.requested",
                  "call.settled",
                  "model.requested",
                  "model.settled",
                  "usage.recorded",
                  "delivery.settled",
                ].includes(ev.type)
              )
                r.events.push(sanitize(ev));
            }
          } else {
            const post = await prisma.socialPost.create({
              data: {
                ...{
                  projectId: drive.projectId,
                  workspaceId: drive.workspaceId,
                },
                provider: "instagram",
                text: c.prompt,
                creatorSokoBotId: world.cmo!.cuso.sokoBotId,
              },
            });
            postId = post.id;
          }
          r.timings.submissionMs = Date.now() - started;
          const settlementStart = Date.now();
          let delivered = false;
          while (Date.now() - started < 360000) {
            if (postId && world.cmo) {
              const { cuso, strategyId, referenceId } = world.cmo;
              const piece = cmoCalendarEntrySchema.parse({
                id: c.id,
                date: "2026-12-07",
                title: c.expected.lines[0],
                format: "image",
                channel: "instagram",
                status: "draft",
                visual: c.prompt,
                headline: c.expected.lines[0],
                styleReferenceId: referenceId,
                socialPostId: postId,
              });
              await advanceCmoMedia(
                {
                  cuso,
                  versionId: strategyId,
                  connected: new Set(),
                  picksPictures: true,
                },
                [{ ...piece, media: [] }],
              );
            }
            await reconcileProjectJobs(mainnet, drive.projectId);
            const jobs = await prisma.projectImageJob.findMany({
              where: { projectId: drive.projectId, createdAt: { gte: began } },
              include: { asset: true, promptSnapshot: true },
              orderBy: { createdAt: "asc" },
            });
            r.jobs = jobs.map((j) => ({
              id: j.id,
              model: findImageModelForEndpoint(j.model)?.id ?? j.model,
              endpoint: j.model,
              status: j.status,
              parentId: j.parentAssetId,
              references: [
                ...j.referenceLibraryIds,
                ...j.referenceAssetIds,
                ...j.referenceFileIds,
              ],
              settings: j.settings as Record<string, unknown>,
              snapshot: sanitize(j.promptSnapshot),
              error: j.error,
              credits:
                j.chargedCents === null
                  ? null
                  : String(convertCentsToCredits(j.chargedCents)),
              createdAt: j.createdAt.toISOString(),
              updatedAt: j.updatedAt.toISOString(),
            }));
            for (const j of jobs) {
              const a = j.asset;
              if (!a || seen.has(a.id)) continue;
              for (const [role, key, type] of [
                ["source", a.blobPathname, a.contentType],
                ["backdrop", a.backdropBlobPathname, a.backdropContentType],
              ] as const) {
                if (!key) continue;
                const file =
                  j.id + "-" + role + "." + (type?.split("/")[1] ?? "png");
                await writeFile(join(dir, file), await readAssetBytes(key));
                r.artifacts.push({
                  role,
                  file,
                  assetId: a.id,
                  parentId: a.parentId,
                });
              }
              seen.add(a.id);
            }
            if (postId) {
              const pick = await prisma.cmoPicturePick.findFirst({
                where: {
                  marketingStrategyId: world.cmo!.strategyId,
                  pieceId: c.id,
                },
                orderBy: { pickedAt: "desc" },
              });
              if (pick)
                r.pick = {
                  candidateJobIds: pick.candidateJobIds,
                  chosenJobId: pick.chosenJobId,
                  reason: pick.reason,
                  costUsd: pick.costUsd,
                };
              const post = await prisma.socialPost.findUniqueOrThrow({
                where: { id: postId },
              });
              const media = Array.isArray(post.media) ? post.media[0] : null;
              if (
                media &&
                typeof media === "object" &&
                !Array.isArray(media) &&
                typeof media.pathname === "string"
              ) {
                const blob = await readLocalBlob(media.pathname);
                if (!blob) throw Error("Delivered Drive export missing");
                const file = "export." + blob.contentType.split("/")[1];
                await writeFile(join(dir, file), blob.bytes);
                r.artifacts.push({ role: "export", file });
                r.finalJobId = pick?.chosenJobId ?? undefined;
                delivered = true;
              }
            } else if (
              jobs.length &&
              jobs.every((j) =>
                ["SUCCEEDED", "FAILED", "CANCELLED", "CANCELED"].includes(
                  j.status,
                ),
              )
            ) {
              const final = jobs.at(-1)!;
              if (final.asset) {
                r.finalJobId = final.id;
                const artifact = r.artifacts.find(
                  (a) => a.assetId === final.asset!.id && a.role === "source",
                )!;
                parents.set(c.id, {
                  id: final.asset.id,
                  file: join(dir, artifact.file),
                });
                delivered = true;
              } else throw Error("Studio job failed to deliver");
            }
            if (delivered) break;
            if (!postId && !jobs.length)
              throw Error("Studio turn produced no image job");
            await sleep(2500);
          }
          r.timings.generationAndSettlementMs = Date.now() - settlementStart;
          if (!delivered) throw Error("Timed out before delivery");
          if (judge) {
            try {
              await judgeSavedImage(r, dir, caseBrand);
            } catch (error) {
              if (!NoObjectGeneratedError.isInstance(error)) throw error;
              r.events.push({
                type: "judge.retry",
                reason:
                  "First response did not satisfy the visual rubric schema",
              });
              await judgeSavedImage(r, dir, caseBrand, true);
            }
          }
        } finally {
          for (const a of r.artifacts) {
            const bytes = await readFile(join(dir, a.file));
            a.sha256 = hash(bytes);
            const m = await sharp(bytes)
              .metadata()
              .catch(() => null);
            if (m) {
              a.width = m.width;
              a.height = m.height;
              a.format = m.format;
            }
          }
          const calls = db
            .prepare("SELECT * FROM request WHERE caseId=? ORDER BY rowid")
            .all(c.id);
          r.provider = calls.map((call) => ({
            ...call,
            payload: JSON.parse(String(call.payload)),
          }));
          r.router =
            c.surface === "studio-chat"
              ? {
                  model: calls.find((x) =>
                    String(x.model).startsWith("anthropic/"),
                  )?.model,
                  arm: (
                    r.jobs[0]?.snapshot as { experimentArm?: string } | null
                  )?.experimentArm,
                }
              : undefined;
          r.reservedUsd = calls.reduce(
            (sum, c) => sum + Number(c.micros) / 1e6,
            0,
          );
          db.prepare("DELETE FROM active").run();
        }
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
