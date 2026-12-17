import { TaskStatus, TaskVisibility } from "@sokosumi/database";
import { describe, expect, it } from "vitest";

import { buildVisibleTaskLinksInclude } from "./task-link";

const VENDOR_ID = "01960001-0001-7001-8001-000000000001";

describe("buildVisibleTaskLinksInclude", () => {
  it("scopes delegated coworker peers by workspace when workspaceId is provided", () => {
    const peerWhere = {
      workspaceId: "ws_org",
      archivedAt: null,
      status: { not: TaskStatus.DRAFT },
      assigneeId: "cow_agent",
    };

    const include = buildVisibleTaskLinksInclude(
      {
        actor: "coworker",
        coworkerId: "cow_agent",
        vendorId: VENDOR_ID,
        context: {
          userId: "user_delegated",
          organizationId: "org_1",
        },
      },
      "ws_org",
    );

    expect(include.linksFrom?.where).toEqual({
      toTask: { is: peerWhere },
    });
    expect(include.linksTo?.where).toEqual({
      fromTask: { is: peerWhere },
    });
  });

  it("scopes delegated coworker peers by delegated userId when workspaceId is absent", () => {
    const peerWhere = {
      ownerId: "user_delegated",
      archivedAt: null,
      status: { not: TaskStatus.DRAFT },
      assigneeId: "cow_agent",
    };

    const include = buildVisibleTaskLinksInclude(
      {
        actor: "coworker",
        coworkerId: "cow_agent",
        vendorId: VENDOR_ID,
        context: {
          userId: "user_delegated",
          organizationId: null,
        },
      },
      undefined,
    );

    expect(include.linksFrom?.where).toEqual({
      toTask: { is: peerWhere },
    });
  });

  it("scopes bare coworker peers to assignee and excludes drafts", () => {
    const peerWhere = {
      archivedAt: null,
      status: { not: TaskStatus.DRAFT },
      assigneeId: "cow_agent",
    };

    const include = buildVisibleTaskLinksInclude(
      {
        actor: "coworker",
        coworkerId: "cow_agent",
        vendorId: VENDOR_ID,
      },
      "ws_should_be_ignored",
    );

    expect(include.linksFrom?.where).toEqual({
      toTask: { is: peerWhere },
    });
  });

  it("includes same-vendor sibling peers only for legacyUnrestricted coworkers", () => {
    const peerWhere = {
      archivedAt: null,
      status: { not: TaskStatus.DRAFT },
      OR: [
        { assigneeId: "cow_agent" },
        {
          assigneeId: { not: "cow_agent" },
          assignee: { vendorId: VENDOR_ID },
        },
      ],
    };

    const include = buildVisibleTaskLinksInclude(
      {
        actor: "coworker",
        coworkerId: "cow_agent",
        vendorId: VENDOR_ID,
        legacyUnrestricted: true,
        requestNetwork: "mainnet",
      },
      "ws_should_be_ignored",
    );

    expect(include.linksFrom?.where).toEqual({
      toTask: { is: peerWhere },
    });
  });

  it("scopes soko bot peers to its assigned non-draft tasks", () => {
    const include = buildVisibleTaskLinksInclude(
      {
        actor: "sokoBot",
        scope: "personal",
        sokoBotId: "30000000-0000-4000-8000-000000000001",
        userId: "user_1",
        workspaceId: "10000000-0000-4000-8000-000000000001",
        organizationId: null,
      },
      "10000000-0000-4000-8000-000000000001",
    );

    const peerWhere = {
      workspaceId: "10000000-0000-4000-8000-000000000001",
      assigneeSokoBotId: "30000000-0000-4000-8000-000000000001",
      status: { not: TaskStatus.DRAFT },
      archivedAt: null,
      AND: [
        {
          OR: [
            { visibility: TaskVisibility.PUBLIC },
            { visibility: TaskVisibility.PRIVATE, ownerId: "user_1" },
          ],
        },
      ],
    };
    expect(include.linksFrom?.where).toEqual({
      toTask: { is: peerWhere },
    });
    expect(include.linksTo?.where).toEqual({
      fromTask: { is: peerWhere },
    });
  });

  it("scopes human peers to public tasks and private tasks owned by the reader", () => {
    const include = buildVisibleTaskLinksInclude(
      {
        actor: "user",
        userId: "user_reader",
        organizationId: "org_1",
        role: "user",
      },
      "ws_org",
    );

    expect(include.linksFrom?.where).toEqual({
      toTask: {
        is: {
          workspaceId: "ws_org",
          archivedAt: null,
          OR: [
            { visibility: TaskVisibility.PUBLIC },
            { visibility: TaskVisibility.PRIVATE, ownerId: "user_reader" },
          ],
        },
      },
    });
  });
});

describe("buildVisibleTaskLinksInclude for a shared Soko Bot", () => {
  it("answers 403 until shared bot visibility exists", () => {
    expect(() =>
      buildVisibleTaskLinksInclude(
        {
          actor: "sokoBot",
          scope: "workspace",
          sokoBotId: "30000000-0000-4000-8000-000000000001",
          userId: null,
          workspaceId: "10000000-0000-4000-8000-000000000001",
          organizationId: "org_1",
          projectId: null,
        },
        "10000000-0000-4000-8000-000000000001",
      ),
    ).toThrow(expect.objectContaining({ status: 403 }));
  });
});
