import { beforeEach, describe, expect, it, vi } from "vitest";
import { notFound } from "@/helpers/error";
import { createNetworkScope } from "@/lib/db/network-scope";
import { persistedToolResult } from "@/lib/soko-bot/persisted-value";
import { chatResultSnapshotSchema } from "@/schemas/chat-result-preview.schema";

const {
  workspace,
  readTask,
  taskSchedule,
  botSchedule,
  decision,
  studioJob,
  asset,
  socialPost,
  socialPosts,
  socialProviderEnabled,
  projectAccess,
  liveFiles,
  fileResources,
  job,
  projects,
  reportMessage,
} = vi.hoisted(() => ({
  workspace: vi.fn(),
  readTask: vi.fn(),
  taskSchedule: vi.fn(),
  botSchedule: vi.fn(),
  decision: vi.fn(),
  studioJob: vi.fn(),
  asset: vi.fn(),
  socialPost: vi.fn(),
  socialPosts: vi.fn(),
  socialProviderEnabled: vi.fn(),
  projectAccess: vi.fn(),
  liveFiles: vi.fn(),
  fileResources: vi.fn(),
  job: vi.fn(),
  projects: vi.fn(),
  reportMessage: vi.fn(),
}));
const networkScope = createNetworkScope("mainnet");
vi.mock("@/lib/db/prisma", () => ({
  networkPrisma: () => ({ job: { findFirst: job } }),
  default: {
    workspace: {
      findFirst: workspace,
      findMany: async () => {
        const row = await workspace();
        return row ? [row] : [];
      },
    },
    project: { findMany: projects },
    socialPost: { findMany: socialPosts },
    taskSchedule: { findFirst: taskSchedule },
    sokoBotSchedule: { findFirst: botSchedule },
    sokoBotPendingDecision: { findFirst: decision },
    job: { findFirst: job },
    fileResource: { findMany: fileResources },
    chatRoomMessage: { findFirst: reportMessage },
  },
}));
vi.mock("@/helpers/access-control", () => ({
  requireTaskReadForWorkspace: readTask,
  requireJobRead: vi.fn(),
}));

vi.mock("@/helpers/social-beta-access", () => ({
  requireSocialBetaAccess: vi
    .fn()
    .mockRejectedValue(new Error("Outside Ads beta")),
}));
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: projectAccess,
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  getJob: studioJob,
  getAsset: asset,
}));
vi.mock("@/services/social-posts.service", () => ({
  getSocialPost: socialPost,
  isSocialPostProviderEnabled: socialProviderEnabled,
}));
vi.mock("@/services/file-search.service", () => ({
  loadLiveResources: liveFiles,
}));
vi.mock("@sokosumi/database/helpers", () => ({
  mapJobWithStatus: (row: unknown) => row,
}));

import {
  hydrateChatResultSnapshots,
  resolveChatResultReference,
} from "./chat-result-preview.service";

const actor = { userId: "owner", workspaceId: "workspace" };
const id = "00000000-0000-4000-8000-000000000001";
const capturedAt = new Date("2026-10-06T10:00:00Z");
describe("authorized chat results", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    liveFiles.mockResolvedValue([]);
    fileResources.mockResolvedValue([]);
    workspace.mockResolvedValue({
      id: "workspace",
      userId: "owner",
      organizationId: null,
    });
    readTask.mockResolvedValue({
      id: "task-1",
      name: "Launch campaign",
      status: "READY",
      description: "Prepare launch",
      number: 12,
      createdAt: capturedAt,
      priority: "HIGH",
      visibility: "PRIVATE",
      _count: { events: 3 },
      participants: [],
      assignee: {
        id: "writer",
        name: "Writer",
        image: "https://example.test/writer.png",
      },
      assigneeUser: null,
      assigneeSokoBot: null,
      project: {
        id: "summer",
        name: "Summer",
        identifier: "SUM",
        logo: "https://example.test/project.png",
      },
      schedule: null,
      events: [],
    });
  });
  it("records the real task state and turns revoked access into an opaque fallback", async () => {
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "task", id: "task-1" },
      actor,
      previewId: id,
      capturedAt,
    });
    expect(snapshot.data).toMatchObject({
      title: "Launch campaign",
      status: "READY",
      assignee: "Writer",
      project: "Summer",
      sourceHref: "/tasks/task-1",
      task: {
        identifier: "SUM-12",
        priority: "HIGH",
        visibility: "PRIVATE",
        commentsCount: 3,
        assignee: { id: "writer", image: "https://example.test/writer.png" },
        project: { id: "summer", logo: "https://example.test/project.png" },
      },
    });
    workspace.mockResolvedValue(null);
    expect(await hydrateChatResultSnapshots([snapshot], "other-user")).toEqual([
      { id, state: "unavailable" },
    ]);
  });

  it("shows a removed task again once it can be read, and stays unavailable while it cannot", async () => {
    const removed = chatResultSnapshotSchema.parse({
      workspaceId: "workspace",
      reference: { kind: "task", id: "task-1" },
      data: {
        id,
        state: "unavailable",
        capturedAt: capturedAt.toISOString(),
        kind: "task",
      },
    });
    const [restored] = await hydrateChatResultSnapshots([removed], "owner");
    expect(restored).toMatchObject({
      state: "available",
      title: "Launch campaign",
    });
    readTask.mockRejectedValue(notFound("Task not found"));
    expect(await hydrateChatResultSnapshots([removed], "owner")).toEqual([
      { id, state: "unavailable" },
    ]);
  });

  it("keeps historical task state while showing the recorded input question", async () => {
    readTask.mockResolvedValue({
      id: "task-1",
      name: "Brief",
      status: "INPUT_REQUIRED",
      description: null,
      schedule: null,
      events: [{ comment: "Which audience?" }],
    });
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "task", id: "task-1" },
      actor,
    });
    readTask.mockResolvedValue({
      id: "task-1",
      name: "Brief revised",
      status: "COMPLETED",
      description: null,
      schedule: null,
      events: [],
    });
    expect(await hydrateChatResultSnapshots([snapshot], "owner")).toMatchObject(
      [
        {
          title: "Brief",
          status: "INPUT_REQUIRED",
          question: "Which audience?",
          assignee: null,
        },
      ],
    );
  });
  it("summarizes an SEO Task without its machine request line", async () => {
    readTask.mockResolvedValue({
      id: "task-1",
      name: "SEO audit full",
      status: "READY",
      description:
        'Full SEO audit of 1 selected page:\n\nseo_audit: {"version":1}',
      number: 12,
      schedule: null,
      events: [],
    });
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "task", id: "task-1" },
      actor,
    });
    expect(snapshot.data.summary).toBe("Full SEO audit of 1 selected page:");
  });

  it("shows tags added after the turn while keeping the reported status", async () => {
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "task", id: "task-1" },
      actor,
    });
    expect(snapshot.data.task?.tags.automatic).toEqual([]);
    readTask.mockResolvedValue({
      id: "task-1",
      name: "Launch campaign",
      status: "RUNNING",
      description: "Prepare launch",
      number: 12,
      schedule: null,
      events: [],
      automaticTags: ["research"],
    });
    const [live] = await hydrateChatResultSnapshots([snapshot], "owner");
    expect(live).toMatchObject({
      status: "READY",
      task: { status: "READY", tags: { automatic: ["research"] } },
    });
  });

  it("distinguishes execution schedules from private bot follow-ups", async () => {
    taskSchedule.mockResolvedValue({
      id: "schedule-1",
      name: "Weekly report",
      state: "ACTIVE",
      description: null,
      nextRunAt: capturedAt,
      timezone: "Europe/Prague",
      expr: "0 9 * * 1",
    });
    botSchedule.mockResolvedValue({
      id: "follow-up",
      name: "Check report",
      enabled: false,
      prompt: "Check progress",
      nextRunAt: capturedAt,
      timezone: "Europe/Prague",
      runOnce: true,
    });
    const execution = await resolveChatResultReference({
      networkScope,
      reference: { kind: "task_schedule", id: "schedule-1" },
      actor,
    });
    const followUp = await resolveChatResultReference({
      networkScope,
      reference: { kind: "bot_schedule", id: "follow-up" },
      actor,
    });
    expect(execution.data).toMatchObject({
      kind: "task_schedule",
      recurrence: "0 9 * * 1",
      sourceHref: "/schedules/schedule-1",
    });
    expect(followUp.data).toMatchObject({
      kind: "bot_schedule",
      status: "PAUSED",
      recurrence: null,
      sourceHref: "/personal-assistant?schedule=follow-up",
    });
    // A card recorded with the old page link opens the schedule's row.
    const [relinked] = await hydrateChatResultSnapshots(
      [
        {
          ...followUp,
          data: { ...followUp.data, sourceHref: "/personal-assistant" },
        },
      ],
      "owner",
    );
    expect(relinked).toMatchObject({
      sourceHref: "/personal-assistant?schedule=follow-up",
    });
    expect(botSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "follow-up",
          workspaceId: "workspace",
          OR: [
            { requestedByUserId: "owner" },
            { sokoBot: { userId: "owner" } },
          ],
        },
      }),
    );
    // In an Organization the member also reaches its shared bots' schedules.
    workspace.mockResolvedValueOnce({
      id: "workspace",
      userId: null,
      organizationId: "organization",
    });
    await resolveChatResultReference({
      networkScope,
      reference: { kind: "bot_schedule", id: "follow-up" },
      actor,
    });
    expect(botSchedule).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { requestedByUserId: "owner" },
            { sokoBot: { userId: "owner" } },
            { sokoBot: { userId: null, deletedAt: null } },
          ],
        }),
      }),
    );
    botSchedule.mockResolvedValue(null);
    expect(
      await hydrateChatResultSnapshots([followUp], "someone-else"),
    ).toEqual([{ id: followUp.data.id, state: "unavailable" }]);
  });
  it("hides a schedule's full-audit request line, also on a card saved before", async () => {
    taskSchedule.mockResolvedValue({
      id: "schedule-1",
      name: "Weekly audit",
      state: "ACTIVE",
      description:
        'Full SEO audit of 2 selected pages:\n\nseo_audit: {"version":1}',
      nextRunAt: capturedAt,
      timezone: "Europe/Prague",
      expr: "0 9 * * 1",
    });
    const card = await resolveChatResultReference({
      networkScope,
      reference: { kind: "task_schedule", id: "schedule-1" },
      actor,
    });
    expect(card.data).toMatchObject({
      summary: "Full SEO audit of 2 selected pages:",
    });
    const [hydrated] = await hydrateChatResultSnapshots(
      [
        {
          ...card,
          data: { ...card.data, summary: 'seo_monitor: {"version":2}' },
        },
      ],
      "owner",
    );
    // The card keeps what it showed when saved, as a sentence, not the raw plan.
    expect(hydrated).toMatchObject({
      summary:
        "SEO monitor. Review its saved plan before the next scheduled run.",
    });
  });
  it("reads scheduled posts through project access outside the Ads beta", async () => {
    socialPost.mockResolvedValue({
      text: "Our launch",
      status: "SCHEDULED",
      provider: "linkedin",
      socialConnection: {
        displayName: "Team",
        externalHandle: "team",
        avatarUrl: "https://example.test/social.png",
      },
      scheduledAt: capturedAt,
      timezone: "UTC",
      media: [],
    });
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "social_post", id: "post", projectId: "project" },
      actor,
    });
    expect(snapshot.data).toMatchObject({
      status: "SCHEDULED",
      summary: "Our launch",
      destination: "linkedin · team",
      social: {
        provider: "linkedin",
        account: {
          displayName: "Team",
          avatarUrl: "https://example.test/social.png",
        },
      },
      scheduledAt: capturedAt.toISOString(),
    });
    expect(projectAccess).toHaveBeenCalledWith(
      { ...actor, projectId: "project" },
      expect.anything(),
    );
    projects.mockRejectedValue(new Error("db offline"));
    await expect(
      hydrateChatResultSnapshots([snapshot], "owner"),
    ).rejects.toThrow("db offline");
    projects.mockReset();
  });
  it.each([true, false])(
    "keeps human approval and rejection permissions live when provider enabled is %s",
    async (providerEnabled) => {
      socialPost.mockResolvedValue({
        text: "Draft from Soko",
        status: "NEEDS_APPROVAL",
        provider: "x",
        revision: 3,
        canApprove: providerEnabled,
        canReject: true,
        socialConnection: null,
        scheduledAt: null,
        publishedAt: null,
        timezone: null,
        media: [],
      });
      const snapshot = await resolveChatResultReference({
        networkScope,
        reference: { kind: "social_post", id: "post", projectId: "project" },
        actor,
      });
      expect(snapshot.data).toMatchObject({
        status: "NEEDS_APPROVAL",
        social: {
          projectId: "project",
          postId: "post",
          revision: 3,
          canApprove: providerEnabled,
          canReject: true,
        },
      });

      // The page read re-derives approval from the live row.
      projects.mockResolvedValue([{ id: "project", workspaceId: "workspace" }]);
      const livePost = {
        id: "post",
        projectId: "project",
        workspaceId: "workspace",
        text: "Draft from Soko",
        provider: "x",
        status: "NEEDS_APPROVAL",
        revision: 3,
        scheduledAt: null,
        publishedAt: null,
        timezone: null,
        media: [],
        project: { workspace: { organization: null } },
        socialConnection: null,
      };
      socialPosts.mockResolvedValue([livePost]);
      socialProviderEnabled.mockReturnValue(providerEnabled);
      const [pending] = await hydrateChatResultSnapshots([snapshot], "owner");
      expect(pending).toMatchObject({
        status: "NEEDS_APPROVAL",
        social: {
          revision: 3,
          canApprove: providerEnabled,
          canReject: true,
        },
      });
      socialPosts.mockResolvedValue([
        { ...livePost, status: "DRAFT", revision: 4 },
      ]);
      const [hydrated] = await hydrateChatResultSnapshots([snapshot], "owner");
      expect(hydrated).toMatchObject({
        status: "DRAFT",
        social: { revision: 4, canApprove: false, canReject: false },
      });
      projects.mockReset();
    },
  );
  it("shows the live post content that matches the revision a human approves", async () => {
    const oldMedia = {
      pathname: "drive/users/owner/before.png",
      fileUrl: "https://store.public.blob.vercel-storage.com/before.png",
      name: "before.png",
      size: 10,
      mimeType: "image/png",
      kind: "image",
    };
    const initialMedia = {
      ...oldMedia,
      transformation: {
        provider: "x",
        code: "smaller_file",
        notice: "X needs a smaller file.",
        original: oldMedia,
      },
    };
    const post = {
      id: "post",
      projectId: "project",
      workspaceId: "workspace",
      text: "Before editing",
      provider: "x",
      status: "NEEDS_APPROVAL",
      revision: 3,
      canApprove: true,
      canReject: true,
      scheduledAt: capturedAt,
      publishedAt: null,
      timezone: "UTC",
      media: [initialMedia],
      project: { workspace: { organization: null } },
      socialConnection: {
        provider: "x",
        externalHandle: "before",
        displayName: "Before",
        avatarUrl: "https://example.test/before.png",
      },
    };
    socialPost.mockResolvedValue(post);
    fileResources.mockResolvedValue([{ id: "old-file" }]);
    liveFiles.mockResolvedValue([
      {
        id: "old-file",
        sourceId: oldMedia.pathname,
        displayName: oldMedia.name,
        mimeType: oldMedia.mimeType,
        sizeBytes: oldMedia.size,
      },
    ]);
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "social_post", id: "post", projectId: "project" },
      actor,
      capturedAt,
    });
    expect(snapshot.data.outputs[0].transformation).toEqual(
      initialMedia.transformation,
    );
    const scheduledAt = new Date("2026-10-07T11:00:00Z");
    const newMedia = {
      ...oldMedia,
      pathname: "drive/users/owner/after.png",
      fileUrl: "https://store.public.blob.vercel-storage.com/after.png",
      name: "after.png",
      transformation: {
        provider: "linkedin",
        code: "resize",
        notice: "LinkedIn will resize this image.",
        original: oldMedia,
      },
    };
    projects.mockResolvedValue([{ id: "project", workspaceId: "workspace" }]);
    socialPosts.mockResolvedValue([
      {
        ...post,
        text: "After editing",
        provider: "linkedin",
        revision: 4,
        scheduledAt,
        timezone: "Europe/Berlin",
        media: [],
        threadParts: [{ media: [newMedia] }],
        socialConnection: {
          provider: "linkedin",
          externalHandle: "after",
          displayName: "After",
          avatarUrl: "https://example.test/after.png",
        },
      },
    ]);
    fileResources.mockResolvedValue([
      {
        id: "new-file",
        workspaceId: "workspace",
        sourceId: newMedia.pathname,
      },
    ]);
    liveFiles.mockResolvedValue([
      {
        id: "new-file",
        sourceId: newMedia.pathname,
        displayName: newMedia.name,
        mimeType: newMedia.mimeType,
        sizeBytes: newMedia.size,
      },
    ]);
    socialProviderEnabled.mockReturnValue(true);

    const [hydrated] = await hydrateChatResultSnapshots([snapshot], "owner");

    expect(hydrated).toMatchObject({
      id: snapshot.data.id,
      capturedAt: capturedAt.toISOString(),
      title: "After editing",
      summary: "After editing",
      destination: "linkedin · after",
      scheduledAt: scheduledAt.toISOString(),
      timezone: "Europe/Berlin",
      social: {
        provider: "linkedin",
        revision: 4,
        canApprove: true,
        canReject: true,
        timestamp: scheduledAt.toISOString(),
        account: {
          handle: "after",
          displayName: "After",
          avatarUrl: "https://example.test/after.png",
        },
      },
      outputs: [
        {
          name: "after.png",
          transformation: newMedia.transformation,
          openHref: "/drive/files/new-file?scope=me",
          previewHref: "/api/drive/files/new-file/content?scope=me",
        },
      ],
    });
    expect(JSON.stringify(hydrated)).not.toContain("old-file");
    projects.mockReset();
  });
  it.each(["FAILED", "CANCELLED", "QUEUED"])(
    "shows %s studio state without invented outputs",
    async (status) => {
      studioJob.mockResolvedValue({
        status,
        prompt: "A banner",
        error: "Generation failed",
        assetId: null,
      });
      const snapshot = await resolveChatResultReference({
        networkScope,
        reference: {
          kind: "studio_job",
          id: "generation",
          projectId: "project",
        },
        actor,
      });
      expect(snapshot.data).toMatchObject({
        status,
        outputs: [],
        summary: "Generation failed",
      });
      expect(asset).not.toHaveBeenCalled();
    },
  );
  it("shows the actual studio output through protected content", async () => {
    studioJob.mockResolvedValue({
      status: "COMPLETED",
      prompt: "A banner",
      error: null,
      assetId: "asset",
    });
    asset.mockResolvedValue({
      id: "asset",
      prompt: "A banner",
      contentType: "image/png",
      bytes: 1200,
    });
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "studio_job", id: "generation", projectId: "project" },
      actor,
    });
    expect(snapshot.data.outputs).toEqual([
      {
        name: "A banner",
        contentType: "image/png",
        sizeBytes: 1200,
        openHref: "/studio?projectId=project&v=asset",
        previewHref: "/api/projects/project/image-studio/assets/asset/content",
        downloadHref: null,
      },
    ]);
  });
  const jobRow = (state: Record<string, unknown>) => ({
    id: "job",
    name: null,
    agentId: "agent",
    agent: { name: "Researcher", icon: null },
    input: null,
    inputSchema: null,
    result: null,
    events: [],
    ...state,
  });
  it.each([
    {
      status: "failed",
      events: [
        {
          status: "FAILED",
          result: "Provider could not read the uploaded document",
          blobs: [],
          links: [],
        },
      ],
      summary: "Provider could not read the uploaded document",
    },
    {
      status: "completed",
      result: "## Findings\n\n**Attention** is on the [hero](https://x.io).",
      events: [],
      summary: "Findings\nAttention is on the hero.",
    },
    { status: "processing", events: [], summary: null },
  ])("summarizes a $status job as plain text", async (state) => {
    job.mockResolvedValue(jobRow(state));
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "job", id: "job" },
      actor,
      previewId: id,
    });
    expect(snapshot.data.summary).toBe(state.summary);
  });

  it("labels the hire input with the Agent's field names instead of raw JSON", async () => {
    job.mockResolvedValue(
      jobRow({
        status: "payment_pending",
        input: JSON.stringify({
          input_url: "https://nmkr.io",
          study_type: "web",
          empty: "",
        }),
        inputSchema: JSON.stringify({
          input_data: [{ id: "input_url", type: "url", name: "Website URL" }],
        }),
      }),
    );
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "job", id: "job" },
      actor,
    });
    expect(snapshot.data.summary).toBeNull();
    expect(snapshot.data.details).toEqual([
      { label: "Website URL", value: "https://nmkr.io" },
      { label: "Study type", value: "web" },
    ]);
  });

  it("shows delegated job outputs without exposing object URLs", async () => {
    job.mockResolvedValue(
      jobRow({
        name: "Research",
        status: "completed",
        result: "Report ready",
        events: [
          {
            status: "COMPLETED",
            result: "Report ready",
            links: [],
            blobs: [
              {
                id: "pdf",
                status: "READY",
                fileUrl: "https://stored.example/pdf",
                name: "report.pdf",
                mimeType: "application/pdf",
                size: null,
              },
              {
                id: "png",
                status: "READY",
                fileUrl: "https://stored.example/png",
                name: "chart.png",
                mimeType: "image/png",
                size: 42n,
              },
              {
                id: "pending",
                status: "PENDING",
                fileUrl: null,
                name: "later.png",
                mimeType: "image/png",
                size: null,
              },
            ],
          },
        ],
      }),
    );
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "job", id: "job" },
      actor,
    });
    expect(snapshot.data.outputs).toHaveLength(2);
    expect(snapshot.data.outputs[0]).toMatchObject({
      name: "report.pdf",
      sizeBytes: null,
      openHref: "/api/jobs/job/files/pdf/content",
      previewHref: "/api/jobs/job/files/pdf/content",
      downloadHref: "/api/jobs/job/files/pdf/content?download=true",
    });
    expect(JSON.stringify(snapshot)).not.toContain("stored.example");
  });

  it("keeps a job card live after the turn that recorded it", async () => {
    job.mockResolvedValue(jobRow({ status: "processing" }));
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "job", id: "job" },
      actor,
    });
    job.mockResolvedValue(jobRow({ status: "completed", result: "Done" }));
    const [live] = await hydrateChatResultSnapshots([snapshot], "owner");
    expect(live).toMatchObject({ status: "completed", summary: "Done" });
    expect("cmoReport" in snapshot.data).toBe(false);
    expect("cmoReport" in live).toBe(false);
  });
  it.each(["application/pdf", "text/plain", "audio/mpeg", "video/mp4"])(
    "offers authorized content for %s previews",
    async (mimeType) => {
      liveFiles.mockResolvedValue([
        { id: "file", displayName: "Output", mimeType, sizeBytes: null },
      ]);
      const snapshot = await resolveChatResultReference({
        networkScope,
        reference: { kind: "file", id: "file" },
        actor,
      });
      expect(snapshot.data.outputs[0].previewHref).toBe(
        "/api/drive/files/file/content?scope=me",
      );
    },
  );
  it("filters private or deleted files on historical reads", async () => {
    liveFiles.mockResolvedValue([
      {
        id: "file",
        displayName: "Report",
        mimeType: "application/pdf",
        sizeBytes: null,
      },
    ]);
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "file", id: "file" },
      actor,
    });
    expect(snapshot.data.outputs[0]).toMatchObject({
      sizeBytes: null,
      previewHref: "/api/drive/files/file/content?scope=me",
      openHref: "/drive/files/file?scope=me",
    });
    liveFiles.mockResolvedValue([]);
    expect(
      await hydrateChatResultSnapshots([snapshot], "someone-else"),
    ).toEqual([{ id: snapshot.data.id, state: "unavailable" }]);
  });
  it("reauthorizes decisions by owner and refreshes only their actionable state", async () => {
    const row = {
      id,
      turnId: id,
      toolName: "update_task",
      proposal: { taskId: "task" },
      reason: "Update brief",
      status: "PENDING",
      expiresAt: new Date("2099-01-01"),
      createdAt: capturedAt,
      updatedAt: capturedAt,
      resolvedAt: null,
      resultingEntityId: null,
    };
    decision.mockResolvedValue(row);
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "decision", id },
      actor,
    });
    decision.mockResolvedValue({
      ...row,
      status: "ACCEPTED",
      resolvedAt: capturedAt,
    });
    expect(await hydrateChatResultSnapshots([snapshot], "owner")).toMatchObject(
      [{ decision: { status: "ACCEPTED" }, status: "PENDING" }],
    );
    expect(decision).toHaveBeenCalledWith({
      where: { id, requestedByUserId: "owner", workspaceId: "workspace" },
    });
    decision.mockResolvedValue(null);
    expect(
      await hydrateChatResultSnapshots([snapshot], "someone-else"),
    ).toEqual([{ id: snapshot.data.id, state: "unavailable" }]);
  });

  it("shows Cuso's report card from his shared room, reverted once it is", async () => {
    const report = {
      kind: "weekly",
      headline: "Week 1",
      done: [],
      upNext: [],
      changes: ["Two more LinkedIn posts a week"],
      results: "No provider metrics yet.",
    };
    reportMessage.mockResolvedValue({
      metadata: { cmo_report: report },
      room: { sharedSokoBot: { projectId: "project-1" } },
    });
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "cmo_report", id },
      actor,
    });
    expect(reportMessage.mock.calls[0]?.[0].where).toMatchObject({
      id,
      deletedAt: null,
      room: { sharedSokoBot: { workspaceId: "workspace" } },
    });
    expect(snapshot.data).toMatchObject({
      kind: "cmo_report",
      title: "Week 1",
      status: "Weekly",
      summary: "No provider metrics yet.",
      sourceHref: "/projects/project-1",
      details: [{ label: "Changed", value: "Two more LinkedIn posts a week" }],
      cmoReport: {
        projectId: "project-1",
        kind: "weekly",
        headline: "Week 1",
        results: "No provider metrics yet.",
        done: [],
        upNext: [],
        changes: ["Two more LinkedIn posts a week"],
        awaitsApproval: false,
        revertedAt: null,
      },
    });
    reportMessage.mockResolvedValue({
      metadata: {
        cmo_report: { ...report, revertedAt: "2026-10-06T11:00:00Z" },
      },
      room: { sharedSokoBot: { projectId: "project-1" } },
    });
    expect(await hydrateChatResultSnapshots([snapshot], "owner")).toMatchObject(
      [
        {
          title: "Week 1",
          status: "Reverted",
          cmoReport: {
            kind: "weekly",
            revertedAt: "2026-10-06T11:00:00.000Z",
          },
        },
      ],
    );
    reportMessage.mockResolvedValue(null);
    expect(await hydrateChatResultSnapshots([snapshot], "owner")).toEqual([
      { id: snapshot.data.id, state: "unavailable" },
    ]);
  });

  it("keeps long recorded results within the existing tool ledger budget", async () => {
    job.mockResolvedValue(
      jobRow({
        status: "completed",
        result: "漢".repeat(4000),
        events: [
          {
            status: "COMPLETED",
            result: null,
            links: [],
            blobs: Array.from({ length: 12 }, (_, index) => ({
              id: `blob-${index}`,
              status: "READY",
              fileUrl: "https://stored.example/file",
              name: "漢".repeat(500),
              mimeType: "application/pdf",
              size: null,
            })),
          },
        ],
      }),
    );
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "job", id: "job" },
      actor,
    });
    expect(
      chatResultSnapshotSchema.safeParse(persistedToolResult(snapshot)).success,
    ).toBe(true);
    expect(snapshot.data.summary).toBe(`${"漢".repeat(599)}…`);
    expect(snapshot.data.outputs.length).toBeGreaterThan(0);
    expect(snapshot.data.outputs.length).toBeLessThan(12);
  });
  it("hydrates mixed-access collections without leaking an inaccessible file", async () => {
    const task = await resolveChatResultReference({
      networkScope,
      reference: { kind: "task", id: "task-1" },
      actor,
    });
    liveFiles.mockResolvedValue([
      {
        id: "private-file",
        displayName: "Confidential.pdf",
        mimeType: "application/pdf",
        sizeBytes: null,
      },
    ]);
    const file = await resolveChatResultReference({
      networkScope,
      reference: { kind: "file", id: "private-file" },
      actor,
    });
    liveFiles.mockResolvedValue([]);
    const cards = await hydrateChatResultSnapshots([task, file], "reader");
    expect(cards).toMatchObject([
      { title: "Launch campaign" },
      { id: file.data.id, state: "unavailable" },
    ]);
    expect(JSON.stringify(cards)).not.toContain("Confidential.pdf");
    expect(JSON.stringify(cards)).not.toContain("private-file");
  });
});

describe("project selection previews", () => {
  it("scopes candidates to the authorized workspace and drops deleted choices on hydration", async () => {
    workspace.mockResolvedValue({
      id: "workspace",
      userId: "owner",
      organizationId: null,
    });
    projects.mockResolvedValue([
      { id, name: "Books", identifier: "BOOK", logo: null },
    ]);
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "project_selection", projectIds: [id] },
      actor,
    });
    expect(projects).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "workspace", id: { in: [id] } },
      }),
    );
    expect(snapshot.data.projectOptions).toEqual([
      { id, name: "Books", identifier: "BOOK", logo: null },
    ]);
    projects.mockResolvedValue([]);
    const [current] = await hydrateChatResultSnapshots([snapshot], "owner");
    expect(current).toMatchObject({ state: "available", projectOptions: [] });
  });
  it("never exposes choices after workspace membership is revoked", async () => {
    workspace.mockResolvedValue({
      id: "workspace",
      userId: "owner",
      organizationId: null,
    });
    projects.mockResolvedValue([
      { id, name: "Books", identifier: null, logo: null },
    ]);
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "project_selection", projectIds: [id] },
      actor,
    });
    workspace.mockResolvedValue(null);
    expect(await hydrateChatResultSnapshots([snapshot], "removed")).toEqual([
      { id: snapshot.data.id, state: "unavailable" },
    ]);
  });

  it("ignores non-UUID projectIds without querying Prisma with invalid UUID syntax", async () => {
    workspace.mockResolvedValue({
      id: "workspace",
      userId: "owner",
      organizationId: null,
    });
    const snapshot = await resolveChatResultReference({
      networkScope,
      reference: { kind: "project_selection", projectIds: ["Acme Marketing"] },
      actor,
    });
    expect(projects).not.toHaveBeenCalled();
    expect(snapshot.data.projectOptions).toEqual([]);
  });
});
