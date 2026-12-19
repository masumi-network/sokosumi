/**
 * Contact search on connections whose search path leaves out `public`, where
 * the extensions live: raw SQL has to name their functions, types and
 * operators with the schema.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import { embedStaleContacts, rankContacts } from "./contact-search.service";
import {
  type ContactActor,
  inContactTransaction,
  listContacts,
  upsertContact,
} from "./contacts.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

// Before Core builds its pool: every connection of this file starts this way.
vi.hoisted(() => {
  if (!process.env.DATABASE_URL?.startsWith("postgres")) return;
  const url = new URL(process.env.DATABASE_URL);
  url.searchParams.set("options", "-c search_path=pg_catalog");
  process.env.DATABASE_URL = url.href;
});

const alice = randomUUID();
const organizationId = randomUUID();
const workspaceId = randomUUID();
const actor: ContactActor = { workspaceId, userId: alice, sokoBotId: null };

describe.runIf(enabled)("contact search without public on the path", () => {
  let contactId: string;

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: alice,
        name: "Alice",
        email: `path-${alice}@sokosumi.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Path",
        slug: `path-${organizationId}`,
      },
    });
    await prisma.workspace.create({
      data: { id: workspaceId, organizationId },
    });
    const { contact } = await inContactTransaction((tx) =>
      upsertContact(tx, actor, {
        name: "Nina Keller",
        location: "Zürich",
        channels: [],
        upsert: false,
      }),
    );
    contactId = contact.id;
  });

  afterAll(async () => {
    await prisma.contact.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: alice } });
  });

  it("runs on such a path", async () => {
    expect(await prisma.$queryRaw`SHOW search_path`).toEqual([
      { search_path: "pg_catalog" },
    ]);
  });

  it("filters the list by a search", async () => {
    const page = await listContacts(actor, {
      filter: { search: "zurich" },
      sort: "updatedAt",
      limit: 10,
    });
    expect(page.items.map((contact) => contact.id)).toEqual([contactId]);
  });

  it("embeds, then ranks by words and by meaning", async () => {
    const embed = async (values: readonly string[]) => ({
      costUsd: 0,
      embeddings: values.map(() => Array.from({ length: 768 }, () => 1)),
    });
    expect(await embedStaleContacts(workspaceId, { embed })).toEqual({
      embedded: 1,
      costUsd: 0,
    });
    const ranked = await rankContacts(workspaceId, "Nina", { embed });
    expect(ranked.map((entry) => entry.id)).toEqual([contactId]);
  });
});
