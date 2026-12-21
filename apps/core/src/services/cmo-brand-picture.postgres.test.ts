/**
 * Real-Postgres proof of a picture's way from the CMO chat into the brand: the
 * upload as a member, what the turn gets, and each change Cuso can make, read
 * back through what posts and videos pick from. Only Blob is in memory.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-brand-picture.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(
  () => new Map<string, { body: Buffer; contentType: string }>(),
);

vi.mock("@/config/env", async (original) => {
  const actual = await original<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), BLOB_READ_WRITE_TOKEN: "t" }),
  };
});
vi.mock("@vercel/blob", async (original) => {
  const actual = await original<typeof import("@vercel/blob")>();
  const blobOf = (pathname: string) => {
    const entry = store.get(pathname);
    const url = `https://store1.public.blob.vercel-storage.com/${pathname}`;
    return entry
      ? {
          url,
          downloadUrl: url,
          pathname,
          contentType: entry.contentType,
          contentDisposition: "inline",
          cacheControl: "",
          size: entry.body.length,
          uploadedAt: new Date(),
          etag: `"${pathname}"`,
        }
      : null;
  };
  return {
    ...actual,
    put: async (
      pathname: string,
      body: Buffer,
      options: { contentType?: string },
    ) => {
      store.set(pathname, {
        body: Buffer.from(body),
        contentType: options.contentType ?? "application/octet-stream",
      });
      return blobOf(pathname);
    },
    head: async (pathname: string) => {
      const blob = blobOf(pathname);
      if (!blob) throw new actual.BlobNotFoundError();
      return blob;
    },
    get: async (pathname: string) => {
      const blob = blobOf(pathname);
      const entry = store.get(pathname);
      return blob && entry
        ? {
            statusCode: 200,
            stream: new Response(new Uint8Array(entry.body)).body,
            headers: new Headers(),
            blob,
          }
        : null;
    },
  };
});

import { channelSlugWithId } from "@/helpers/channel-slug";
import prisma from "@/lib/db/prisma";
import { withAttachmentNote } from "@/services/chat-room-mention-context";
import {
  listCmoBrandPictures,
  listCmoChangeablePictures,
} from "@/services/cmo-brand-media.service";
import {
  cmoTurnPictures,
  saveCmoChatPicture,
} from "@/services/cmo-chat-picture.service";
import { executeCmoBrandPicturesTool } from "@/services/soko-bot-runtime/cmo-brand-pictures";
import {
  deleteSeededCusos,
  type Seeded,
  seedCuso,
} from "@/test-fixtures/cmo-competitors-db";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

/** Cuso with the shared room `createSharedSokoBot` gives him. */
async function cusoWithRoom(): Promise<Seeded> {
  const cuso = await seedCuso();
  const room = await prisma.chatRoom.create({
    data: {
      organizationId: cuso.organizationId,
      createdByUserId: cuso.userId,
      name: "Cuso",
      slug: channelSlugWithId("Cuso", cuso.sokoBotId, "bot"),
      discoverability: "public",
      userMembers: { create: [{ userId: cuso.userId, access: "member" }] },
      readStates: { create: [{ userId: cuso.userId }] },
      sokoBotMembers: { create: [{ sokoBotId: cuso.sokoBotId }] },
    },
    select: { id: true },
  });
  await prisma.sokoBot.update({
    where: { id: cuso.sokoBotId },
    data: { sharedRoomId: room.id },
  });
  return cuso;
}

async function picture(color: string, alpha = false): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({
      create: {
        width: 900,
        height: 700,
        channels: alpha ? 4 : 3,
        background: alpha ? { r: 20, g: 20, b: 20, alpha: 0.5 } : color,
      },
    })
      .png()
      .toBuffer(),
  );
}

/** A turn a member started in Cuso's chat, as the tool call sees it. */
async function chatTurn(cuso: Seeded, userMessage: string) {
  const turn = await prisma.sokoBotTurn.create({
    data: {
      sokoBotId: cuso.sokoBotId,
      workspaceId: cuso.workspaceId,
      requestedByUserId: cuso.userId,
      versionId: "cmo-v43",
      source: "CHAT",
      status: "RUNNING",
      clientTurnId: randomUUID(),
      userMessage,
      capabilityNames: ["manage_brand_pictures"],
      deadlineAt: new Date(Date.now() + 60_000),
      contextSnapshot: {
        create: {
          generatedAt: new Date(),
          schemaVersion: 1,
          hash: "h",
          packet: { workspace: { marketing: {} } },
          byteSize: 1,
          tokenEstimate: 1,
          counts: {},
          omissions: [],
        },
      },
    },
  });
  const run = (input: Record<string, unknown>) =>
    executeCmoBrandPicturesTool(
      {
        input,
      } as unknown as Parameters<typeof executeCmoBrandPicturesTool>[0],
      { turn, askedByKind: "MEMBER", guest: false } as unknown as Parameters<
        typeof executeCmoBrandPicturesTool
      >[1],
    );
  return { turn, run };
}

describe.runIf(enabled)("a picture sent to Cuso in chat", () => {
  afterEach(async () => {
    await deleteSeededCusos();
    store.clear();
  });

  it("reaches the turn, becomes a brand picture and the logo, and can be replaced and removed", async () => {
    const cuso = await cusoWithRoom();
    const send = async (filename: string, bytes: Uint8Array) =>
      saveCmoChatPicture({
        userId: cuso.userId,
        projectId: cuso.projectId,
        filename,
        picture: bytes,
      });
    const team = await send("team.png", await picture("#aa3300"));
    const logo = await send("logo.png", await picture("#000000", true));
    expect(await listCmoBrandPictures(cuso.projectId)).toEqual([]);

    const message = withAttachmentNote(
      "Use these.",
      `Use these.\n\n![${team.name}](${team.url})\n\n![${logo.name}](${logo.url})`,
    );
    const { turn, run } = await chatTurn(cuso, message);
    const seen = await cmoTurnPictures(turn.id, message);
    expect(seen?.pictures).toHaveLength(2);
    expect(seen?.note).toContain(team.fileId);
    expect(seen?.note).toContain(logo.fileId);

    const saved = (await run({
      action: "save",
      fileId: team.fileId,
      description: "The team in the workshop",
    })) as { fileId: string };
    expect(await listCmoBrandPictures(cuso.projectId)).toMatchObject([
      { fileId: saved.fileId },
    ]);

    await run({ action: "set_logo", fileId: logo.fileId });
    const withLogo = await listCmoChangeablePictures(cuso.projectId);
    expect(withLogo.logo).not.toBeNull();
    expect(withLogo.pictures).toMatchObject([
      { fileId: saved.fileId, fromOwner: true },
    ]);

    const fresh = await send("fresh.png", await picture("#0033aa"));
    const next = (await run({
      action: "save",
      fileId: fresh.fileId,
      description: "The new shop front",
      replacesFileId: saved.fileId,
    })) as { fileId: string };
    expect(await listCmoBrandPictures(cuso.projectId)).toMatchObject([
      { fileId: next.fileId },
    ]);

    await run({ action: "remove", fileId: next.fileId });
    expect(await listCmoBrandPictures(cuso.projectId)).toEqual([]);
    expect(
      await prisma.fileResource.count({ where: { id: next.fileId } }),
    ).toBe(1);

    await run({ action: "clear_logo" });
    expect((await listCmoChangeablePictures(cuso.projectId)).logo).toBeNull();
  });

  it("keeps another business's member and files out", async () => {
    const mine = await cusoWithRoom();
    const theirs = await cusoWithRoom();
    const bytes = await picture("#112233");
    await expect(
      saveCmoChatPicture({
        userId: mine.userId,
        projectId: theirs.projectId,
        filename: "x.png",
        picture: bytes,
      }),
    ).rejects.toThrow();
    const sent = await saveCmoChatPicture({
      userId: theirs.userId,
      projectId: theirs.projectId,
      filename: "x.png",
      picture: bytes,
    });
    const message = withAttachmentNote("Look.", `![x.jpg](${sent.url})`);
    const { turn, run } = await chatTurn(mine, message);
    expect(await cmoTurnPictures(turn.id, message)).toBeNull();
    await expect(
      run({ action: "save", fileId: sent.fileId, description: "Not mine" }),
    ).rejects.toThrow("No PNG, JPEG or WebP picture of this Project");
    await expect(
      run({ action: "set_logo", fileId: sent.fileId }),
    ).rejects.toThrow("No PNG, JPEG or WebP picture of this Project");
  });
});
