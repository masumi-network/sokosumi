import assert from "node:assert/strict";

import { beforeEach, describe, it } from "vitest";

import type { Prisma } from "../generated/prisma/client.js";
import { clearServiceplanGrantWorkspaceCacheForTests } from "./vendor-grant.repository.js";
import { workspaceRepository } from "./workspace.repository.js";
import { PersonalWorkspaceMissingError } from "./workspace-errors.js";

describe("workspaceRepository", () => {
  beforeEach(() => {
    clearServiceplanGrantWorkspaceCacheForTests();
  });

  it("returns the existing personal workspace when resolving a personal context", async () => {
    let findUniqueCall: unknown;
    let grantFindUniqueCall: unknown;
    const tx = {
      workspace: {
        findUnique: async (args: unknown) => {
          findUniqueCall = args;
          return {
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            id: "workspace-user-1",
            organizationId: null,
            updatedAt: new Date("2026-01-01T00:00:00.000Z"),
            userId: "user-1",
          };
        },
        create: async () => {
          throw new Error("create should not be called");
        },
      },
      vendorGrant: {
        findUnique: async (args: unknown) => {
          grantFindUniqueCall = args;
          return null;
        },
        create: async () => ({ id: "grant-1" }),
      },
      vendor: {
        findUnique: async () => ({
          id: "01960001-0001-7001-8001-000000000001",
        }),
      },
    } as unknown as Prisma.TransactionClient;

    const workspace = await workspaceRepository.resolveWorkspaceForContext(
      "user-1",
      null,
      tx,
    );

    assert.equal(workspace.id, "workspace-user-1");
    assert.deepEqual(findUniqueCall, {
      where: { userId: "user-1" },
    });
    assert.deepEqual(grantFindUniqueCall, {
      where: {
        vendorId_workspaceId: {
          vendorId: "01960001-0001-7001-8001-000000000001",
          workspaceId: "workspace-user-1",
        },
      },
      select: { id: true },
    });
  });

  it("creates the organization workspace when it is missing", async () => {
    let findUniqueCall: unknown;
    let createCall: unknown;
    let grantCreateCall: unknown;
    let labelCreateManyCall: unknown;
    const tx = {
      workspace: {
        findUnique: async (args: unknown) => {
          findUniqueCall = args;
          return null;
        },
        create: async (args: unknown) => {
          createCall = args;
          return {
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            id: "workspace-org-1",
            organizationId: "org-1",
            updatedAt: new Date("2026-01-01T00:00:00.000Z"),
            userId: null,
          };
        },
      },
      workspaceLabel: {
        createMany: async (args: unknown) => {
          labelCreateManyCall = args;
          return { count: 42 };
        },
      },
      vendorGrant: {
        findUnique: async () => null,
        create: async (args: unknown) => {
          grantCreateCall = args;
          return { id: "grant-1" };
        },
      },
      vendor: {
        findUnique: async () => ({
          id: "01960001-0001-7001-8001-000000000001",
        }),
      },
    } as unknown as Prisma.TransactionClient;

    const workspace = await workspaceRepository.resolveWorkspaceForContext(
      "user-1",
      "org-1",
      tx,
    );

    assert.equal(workspace.id, "workspace-org-1");
    assert.deepEqual(findUniqueCall, {
      where: { organizationId: "org-1" },
    });
    assert.deepEqual(createCall, {
      data: { organizationId: "org-1" },
    });
    assert.deepEqual(grantCreateCall, {
      data: {
        vendorId: "01960001-0001-7001-8001-000000000001",
        workspaceId: "workspace-org-1",
        permission: "workspace",
        status: "GRANTED",
        resolvedAt: (grantCreateCall as { data: { resolvedAt: Date } }).data
          .resolvedAt,
        resolvedById: null,
        grantedOnWorkspaceCreate: true,
      },
    });

    // The vocabulary seed fires on this creation path too. Without it the
    // workspace produces no tags ever, silently: the suggestion job counts
    // zero labels, completes, and reports success.
    const seeded = labelCreateManyCall as {
      data: { workspaceId: string; createdByUserId: null }[];
      skipDuplicates: boolean;
    };
    assert.equal(seeded.data.length, 42);
    assert.equal(seeded.skipDuplicates, true);
    assert.equal(seeded.data[0].workspaceId, "workspace-org-1");
    // Null is the provenance marker: the only thing telling a label the
    // product shipped from one a person made.
    assert.equal(
      seeded.data.every((row) => row.createdByUserId === null),
      true,
    );
  });

  it("does not create a personal workspace when resolving a missing personal context", async () => {
    let createCalled = false;
    const tx = {
      workspace: {
        findUnique: async () => null,
        create: async () => {
          createCalled = true;
          throw new Error("create should not be called");
        },
      },
      vendorGrant: {
        findUnique: async () => null,
        create: async () => ({ id: "grant-1" }),
      },
      vendor: {
        findUnique: async () => ({
          id: "01960001-0001-7001-8001-000000000001",
        }),
      },
    } as unknown as Prisma.TransactionClient;

    await assert.rejects(
      () => workspaceRepository.resolveWorkspaceForContext("user-1", null, tx),
      PersonalWorkspaceMissingError,
    );
    assert.equal(createCalled, false);
  });
});
