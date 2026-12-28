import {
  FileExtractionState,
  FileIndexJobPipeline,
  FileMetadataProvenance,
  FileMetadataState,
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
  type Prisma,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import {
  isDriveFolderMarker,
  normalizeFileResourceName,
} from "@sokosumi/utils";

import prisma from "@/lib/db/prisma";
import { driveOwnerOf } from "@/lib/drive-blob";
import { ensureEvidenceScope } from "@/lib/files/evidence-scope";
import { enqueueFileIndexJob } from "@/lib/files/index-jobs";
import {
  ensureDriveFoldersHolding,
  recordDriveFolderWriteFailure,
} from "@/services/drive-folder.service";

/**
 * The catalog is what turns "an object at a pathname" into a document with a
 * durable identity. A Drive file that is renamed, moved or replaced keeps the
 * same resource id — which is what lets a manual tag, a confirmed project and
 * a deep link survive all three.
 *
 * Nothing here grants access. Every row records which canonical source
 * governs it, and every read re-asks that source.
 */

export interface DriveResourceKey {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
  pathname: string;
}

function toSourceScope(scope: "user" | "organization"): FileSourceScope {
  return scope === "user" ? FileSourceScope.USER : FileSourceScope.ORGANIZATION;
}

export const DRIVE_CATALOG_RESUME_MS = 15 * 60 * 1000;

/** A change outside the catalog can invalidate an earlier part of a scan. */
export async function invalidateDriveCatalogScan(
  client: Prisma.TransactionClient,
  key: { sourceScope: FileSourceScope; ownerId: string },
): Promise<void> {
  await client.fileEvidenceScope.updateMany({
    where: {
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: key.sourceScope,
      sourceId: key.ownerId,
    },
    data: {
      catalogScan: PrismaRaw.DbNull,
      catalogVerifiedAt: null,
      catalogDueAt: new Date(Date.now() + DRIVE_CATALOG_RESUME_MS),
      catalogLeaseId: null,
      catalogLeaseUntil: null,
    },
  });
}

/**
 * Reserve identity for an upload that has not happened yet. Called when the
 * Blob grant is minted, so a finalize callback has something to authenticate
 * against and an abandoned grant is visible as a pending resource rather than
 * as nothing at all.
 */
export async function reserveDriveUploadResource(input: {
  key: DriveResourceKey;
  displayName: string;
  mimeType: string;
  sizeBytes: number;
  /** The Task the file was saved from, e.g. a Task result saved as a Document. */
  sourceTaskId?: string;
}): Promise<{ resourceId: string; versionId: string }> {
  const { key } = input;
  const sourceScope = toSourceScope(key.scope);

  return prisma.$transaction(async (tx) => {
    await ensureEvidenceScope(
      {
        workspaceId: key.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope,
        sourceId: key.ownerId,
      },
      tx,
    );
    await ensureDriveFoldersHolding(key.workspaceId, [key.pathname], tx);

    const existing = await tx.fileResource.findUnique({
      where: {
        workspaceId_sourceKind_sourceScope_sourceId: {
          workspaceId: key.workspaceId,
          sourceKind: FileSourceKind.DRIVE_UPLOAD,
          sourceScope,
          sourceId: key.pathname,
        },
      },
      select: { id: true, contentRevision: true },
    });

    if (existing) {
      // Replacing the bytes at a live pathname is a new version of the same
      // document, so manual metadata and the deep link both survive it. A
      // tombstoned resource cannot appear here: deletion releases its path.
      const revision = existing.contentRevision + 1;
      const version = await tx.fileVersion.create({
        data: {
          resourceId: existing.id,
          revision,
          objectKey: key.pathname,
          sizeBytes: input.sizeBytes,
          mimeType: input.mimeType,
        },
        select: { id: true },
      });
      await tx.fileResource.update({
        where: { id: existing.id },
        data: {
          contentRevision: revision,
          displayName: input.displayName,
          normalizedName: normalizeFileResourceName(input.displayName),
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
        },
      });
      // A reservation whose bytes never landed belongs to whichever upload
      // claims it next, so it takes that upload's Task. A live document keeps
      // the Task it was saved from across edits. The lifecycle check sits on
      // the write itself, so a finalize that lands after the read above still
      // wins.
      await tx.fileResource.updateMany({
        where: { id: existing.id, lifecycle: FileResourceLifecycle.PENDING },
        data: { sourceTaskId: input.sourceTaskId ?? null },
      });
      return { resourceId: existing.id, versionId: version.id };
    }

    const resource = await tx.fileResource.create({
      data: {
        workspaceId: key.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope,
        sourceId: key.pathname,
        ownerUserId: key.scope === "user" ? key.ownerId : null,
        ownerOrganizationId: key.scope === "organization" ? key.ownerId : null,
        displayName: input.displayName,
        normalizedName: normalizeFileResourceName(input.displayName),
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        sourceTaskId: input.sourceTaskId ?? null,
        lifecycle: FileResourceLifecycle.PENDING,
        versions: {
          create: {
            revision: 1,
            objectKey: key.pathname,
            sizeBytes: input.sizeBytes,
            mimeType: input.mimeType,
          },
        },
      },
      select: { id: true, versions: { select: { id: true } } },
    });

    return { resourceId: resource.id, versionId: resource.versions[0].id };
  });
}

/**
 * Turn a reserved upload into a live document once the bytes are verified.
 * Filename and safe metadata are searchable from this moment; text follows
 * when extraction finishes.
 */
export async function activateDriveUploadResource(input: {
  key: DriveResourceKey;
  sizeBytes: number;
  mimeType: string;
  projectId?: string;
  actorUserId?: string;
}): Promise<{ resourceId: string } | null> {
  const sourceScope = toSourceScope(input.key.scope);

  const resource = await prisma.fileResource.findUnique({
    where: {
      workspaceId_sourceKind_sourceScope_sourceId: {
        workspaceId: input.key.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope,
        sourceId: input.key.pathname,
      },
    },
    select: { id: true, contentRevision: true, tombstonedAt: true },
  });
  if (!resource || resource.tombstonedAt) return null;

  await prisma.$transaction(async (tx) => {
    // Again, though the reservation recorded them: a folder delete between
    // the two forgets the folder, and the bytes still land in it.
    await ensureDriveFoldersHolding(
      input.key.workspaceId,
      [input.key.pathname],
      tx,
    );
    await tx.fileResource.update({
      where: { id: resource.id },
      data: {
        lifecycle: FileResourceLifecycle.ACTIVE,
        sizeBytes: input.sizeBytes,
        mimeType: input.mimeType,
      },
    });
    await tx.fileVersion.updateMany({
      where: { resourceId: resource.id, revision: resource.contentRevision },
      data: { sizeBytes: input.sizeBytes, mimeType: input.mimeType },
    });
    if (input.projectId) {
      const evidenceScope = await ensureEvidenceScope(
        {
          workspaceId: input.key.workspaceId,
          sourceKind: FileSourceKind.DRIVE_UPLOAD,
          sourceScope,
          sourceId: input.key.ownerId,
        },
        tx,
      );
      await tx.fileProjectLink.upsert({
        where: {
          resourceId_projectId_evidenceScopeId: {
            resourceId: resource.id,
            projectId: input.projectId,
            evidenceScopeId: evidenceScope.id,
          },
        },
        create: {
          resourceId: resource.id,
          projectId: input.projectId,
          state: FileMetadataState.CONFIRMED,
          provenance: FileMetadataProvenance.MANUAL,
          evidenceScopeId: evidenceScope.id,
          contentRevision: resource.contentRevision,
          decidedByUserId: input.actorUserId ?? null,
          decidedAt: new Date(),
        },
        update: {
          state: FileMetadataState.CONFIRMED,
          decidedByUserId: input.actorUserId ?? null,
          decidedAt: new Date(),
        },
      });
    }
    await enqueueFileIndexJob(
      {
        resourceId: resource.id,
        pipeline: FileIndexJobPipeline.EXTRACT,
        contentRevision: resource.contentRevision,
      },
      tx,
    );
  });

  return { resourceId: resource.id };
}

/**
 * A rename keeps the document. Only the name and the object key move, so
 * nothing is re-extracted and no label is lost.
 */
export async function renameDriveUploadResource(input: {
  workspaceId: string;
  scope: "user" | "organization";
  fromPathname: string;
  toPathname: string;
  displayName: string;
}): Promise<void> {
  const sourceScope = toSourceScope(input.scope);

  await prisma.$transaction(async (tx) => {
    const findResource = () =>
      tx.fileResource.findUnique({
        where: {
          workspaceId_sourceKind_sourceScope_sourceId: {
            workspaceId: input.workspaceId,
            sourceKind: FileSourceKind.DRIVE_UPLOAD,
            sourceScope,
            sourceId: input.fromPathname,
          },
        },
        select: { id: true, contentRevision: true },
      });
    let resource = await findResource();
    if (!resource && !isDriveFolderMarker(input.fromPathname)) {
      const owner = driveOwnerOf(input.fromPathname);
      if (owner) {
        await invalidateDriveCatalogScan(tx, owner);
        // Adoption may have committed while the mutation waited for the lease row.
        resource = await findResource();
      }
    }
    if (!resource) return;

    await tx.fileResource.update({
      where: { id: resource.id },
      data: {
        sourceId: input.toPathname,
        displayName: input.displayName,
        normalizedName: normalizeFileResourceName(input.displayName),
        metadataRevision: { increment: 1 },
      },
    });
    await tx.fileVersion.updateMany({
      where: { resourceId: resource.id, revision: resource.contentRevision },
      data: { objectKey: input.toPathname },
    });
  });
}

/**
 * Deletion tombstones the resource, drops its passages so it stops matching
 * at once, and cancels the work that would otherwise write derived bytes
 * after the source is gone.
 */
export async function tombstoneDriveUploadResource(input: {
  workspaceId: string;
  scope: "user" | "organization";
  pathname: string;
}): Promise<void> {
  const sourceScope = toSourceScope(input.scope);

  await prisma.$transaction(async (tx) => {
    const findResource = () =>
      tx.fileResource.findUnique({
        where: {
          workspaceId_sourceKind_sourceScope_sourceId: {
            workspaceId: input.workspaceId,
            sourceKind: FileSourceKind.DRIVE_UPLOAD,
            sourceScope,
            sourceId: input.pathname,
          },
        },
        select: { id: true },
      });
    let resource = await findResource();
    if (!resource && !isDriveFolderMarker(input.pathname)) {
      const owner = driveOwnerOf(input.pathname);
      if (owner) {
        // Deleting an unseen object cannot invalidate earlier pages.
        await tx.fileEvidenceScope.updateMany({
          where: {
            sourceKind: FileSourceKind.DRIVE_UPLOAD,
            sourceScope: owner.sourceScope,
            sourceId: owner.ownerId,
            catalogLeaseId: { not: null },
          },
          data: { catalogLeaseId: null, catalogLeaseUntil: null },
        });
        // Adoption may have committed while the mutation waited for the lease row.
        resource = await findResource();
      }
    }
    if (!resource) return;

    await tx.fileResource.update({
      where: { id: resource.id },
      data: {
        lifecycle: FileResourceLifecycle.TOMBSTONED,
        tombstonedAt: new Date(),
        aclRevision: { increment: 1 },
        // Release the pathname. A later upload to the same path is a
        // different document and must get its own identity — it does not
        // inherit this one's labels by coincidence of name, and this one
        // cannot be resurrected by re-uploading over it.
        sourceId: `${input.pathname}#tombstoned:${resource.id}`,
      },
    });

    // Chunks go now: a tombstoned document must stop matching immediately,
    // not when a sweeper next runs.
    await tx.fileChunk.deleteMany({
      where: { version: { resourceId: resource.id } },
    });
    await tx.fileIndexJob.updateMany({
      where: { resourceId: resource.id, state: { in: ["QUEUED", "LEASED"] } },
      data: { state: "CANCELLED", lastError: "resource tombstoned" },
    });
    await tx.fileIndexArtifact.updateMany({
      where: { job: { resourceId: resource.id }, state: "ACTIVE" },
      data: { state: "ABANDONED" },
    });
    // The store's evidence scope is deliberately left alone. Deleting one
    // file does not change who may read the store, and bumping the scope
    // version would invalidate every other document's chunks with it.
  });
}

/**
 * Adopt a Drive object the catalog has never seen — an upload from before
 * this feature, or one whose finalize call was lost. The bytes are already
 * authorized by the caller's Drive gate; this only gives them an identity.
 */
export async function adoptDriveUploadResource(input: {
  key: DriveResourceKey;
  displayName: string;
  mimeType: string | null;
  sizeBytes: number;
  uploadedAt: Date;
  extractionRunAfter?: Date;
  expectedReservation?: { id: string; contentRevision: number };
  client?: Prisma.TransactionClient;
}): Promise<string | null> {
  // One transaction: a failed enqueue must not leave an ACTIVE row that no
  // check activates again and nothing extracts.
  if (!input.client)
    return prisma.$transaction((client) =>
      adoptDriveUploadResource({ ...input, client }),
    );
  const client = input.client;
  const sourceScope = toSourceScope(input.key.scope);

  const existing = await client.fileResource.findUnique({
    where: {
      workspaceId_sourceKind_sourceScope_sourceId: {
        workspaceId: input.key.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope,
        sourceId: input.key.pathname,
      },
    },
    select: {
      id: true,
      lifecycle: true,
      contentRevision: true,
      tombstonedAt: true,
    },
  });

  // A stale listing cannot recover a reservation that moved, was deleted or was reused.
  if (
    input.expectedReservation &&
    (existing?.id !== input.expectedReservation.id ||
      existing.contentRevision !== input.expectedReservation.contentRevision ||
      existing.tombstonedAt !== null)
  )
    return null;

  await ensureDriveFoldersHolding(
    input.key.workspaceId,
    [input.key.pathname],
    client,
  );

  if (existing) {
    if (existing.lifecycle === FileResourceLifecycle.PENDING) {
      // A reused reservation is past revision 1: extract the bytes it holds.
      const activated = await client.fileResource.updateMany({
        where: {
          id: existing.id,
          sourceId: input.key.pathname,
          lifecycle: FileResourceLifecycle.PENDING,
          contentRevision: existing.contentRevision,
          tombstonedAt: null,
        },
        data: { lifecycle: FileResourceLifecycle.ACTIVE },
      });
      if (activated.count === 1)
        await enqueueFileIndexJob(
          {
            resourceId: existing.id,
            pipeline: FileIndexJobPipeline.EXTRACT,
            contentRevision: existing.contentRevision,
            runAfter: input.extractionRunAfter,
          },
          client,
        );
      else if (input.expectedReservation) return null;
    }
    return existing.id;
  }

  await ensureEvidenceScope(
    {
      workspaceId: input.key.workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope,
      sourceId: input.key.ownerId,
    },
    client,
  );

  const resource = await client.fileResource.create({
    data: {
      workspaceId: input.key.workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope,
      sourceId: input.key.pathname,
      ownerUserId: input.key.scope === "user" ? input.key.ownerId : null,
      ownerOrganizationId:
        input.key.scope === "organization" ? input.key.ownerId : null,
      displayName: input.displayName,
      normalizedName: normalizeFileResourceName(input.displayName),
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      lifecycle: FileResourceLifecycle.ACTIVE,
      createdAt: input.uploadedAt,
      versions: {
        create: {
          revision: 1,
          objectKey: input.key.pathname,
          sizeBytes: input.sizeBytes,
          mimeType: input.mimeType,
          extractionState: FileExtractionState.PENDING,
        },
      },
    },
    select: { id: true },
  });

  await enqueueFileIndexJob(
    {
      resourceId: resource.id,
      pipeline: FileIndexJobPipeline.EXTRACT,
      contentRevision: 1,
      runAfter: input.extractionRunAfter,
    },
    client,
  );

  return resource.id;
}

/**
 * Apply a completed blob mutation to the catalog.
 *
 * Four routes mutate Drive objects: single-file delete, folder delete, file
 * move and folder rename. Only the first told the catalog. The other three
 * left tombstoned or relocated documents fully indexed, so a deleted
 * document kept matching full-text search and kept returning content
 * snippets — and a later upload into a vacated pathname inherited the moved
 * file's manual tags, which is exactly what `tombstoneDriveUploadResource`'s
 * own comment says must be impossible.
 *
 * These two wrappers exist so a route reconciles by handing over the
 * pathnames it actually changed. Both delegate to the per-pathname helpers,
 * which are idempotent and return quietly for a pathname the catalog has
 * never seen — a Drive folder holds folder markers and pre-catalog uploads
 * as well as catalogued files.
 */
export async function tombstoneDriveUploadResources(input: {
  workspaceId: string;
  scope: "user" | "organization";
  pathnames: readonly string[];
}): Promise<void> {
  for (const pathname of input.pathnames) {
    await tombstoneDriveUploadResource({
      workspaceId: input.workspaceId,
      scope: input.scope,
      pathname,
    });
  }
}

export async function reconcileDriveUploadMoves(input: {
  workspaceId: string;
  scope: "user" | "organization";
  moves: readonly { fromPathname: string; toPathname: string }[];
}): Promise<void> {
  // Every object that moved, catalogued or not: a folder marker and a
  // pre-catalog upload put a folder at the destination as a document does.
  await ensureDriveFoldersHolding(
    input.workspaceId,
    input.moves.map((move) => move.toPathname),
  ).catch((cause) => recordDriveFolderWriteFailure(input.workspaceId, cause));
  for (const move of input.moves) {
    // A move changes the folder, not the filename, so the display name is
    // the destination's last segment — which for a pure relocation is the
    // name the document already had.
    const displayName = move.toPathname.split("/").pop() ?? move.toPathname;
    await renameDriveUploadResource({
      workspaceId: input.workspaceId,
      scope: input.scope,
      fromPathname: move.fromPathname,
      toPathname: move.toPathname,
      displayName,
    });
  }
}
