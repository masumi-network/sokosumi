/**
 * Real-Postgres proof that a reference a person removed leaves Cuso's search,
 * and that restoring it brings it back.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter @sokosumi/core exec vitest run src/services/reference-library.service.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterEach, expect, it } from "vitest";

import { vectorLiteral } from "@/lib/contacts/embeddings";
import prisma from "@/lib/db/prisma";
import { findStyleReferences } from "@/services/reference-library.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const VECTOR = Array.from({ length: 768 }, (_, at) => (at === 0 ? 1 : 0));
const embed = async () => ({ embeddings: [VECTOR], costUsd: 0 });
const created: string[] = [];

async function seedReference(kind: string): Promise<string> {
  const { id } = await prisma.referenceImage.create({
    data: {
      libraryPath: `test/${randomUUID()}.jpg`,
      pathname: `library/test/${randomUUID()}.jpg`,
      width: 1200,
      height: 1600,
      title: "Poster",
      maker: "Unknown",
      date: "1950",
      source: "test",
      credit: "test",
      kind,
      era: "1950s",
      description: "A bold poster.",
      subjects: [],
      technique: "lithograph",
      layout: "central figure",
      lettering: "slab serif",
      palette: [],
      mood: [],
      suits: ["promo"],
      textAmount: "little",
      usable: 5,
    },
    select: { id: true },
  });
  created.push(id);
  await prisma.$executeRaw`
    UPDATE ${sharedTable("reference_image")}
    SET "embedding" = ${vectorLiteral(VECTOR)}::vector
    WHERE "id" = ${id}::uuid`;
  return id;
}

afterEach(async () => {
  await prisma.referenceImage.deleteMany({ where: { id: { in: created } } });
  created.length = 0;
});

it.skipIf(!enabled)(
  "leaves a removed reference out of the search, and a restored one in",
  async () => {
    const kind = `test-kind-${randomUUID()}`;
    const kept = await seedReference(kind);
    const removed = await seedReference(kind);
    await prisma.referenceImage.update({
      where: { id: kept },
      data: { reviewStatus: "KEPT" },
    });
    await prisma.referenceImage.update({
      where: { id: removed },
      data: { reviewStatus: "REMOVED" },
    });
    const search = () =>
      findStyleReferences(
        { about: "a bold poster", kinds: [kind as never], limit: 8 },
        embed,
      );

    expect((await search()).map((row) => row.id)).toEqual([kept]);

    await prisma.referenceImage.update({
      where: { id: removed },
      data: { reviewStatus: "UNSURE" },
    });
    expect((await search()).map((row) => row.id).sort()).toEqual(
      [kept, removed].sort(),
    );
  },
);
