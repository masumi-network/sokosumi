import type { TaskEvent } from "@sokosumi/core-client";
import { Channel, TaskEventStatus, TaskStatus } from "@sokosumi/core-client";
import { expectConsole } from "@sokosumi/utils/test-console";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskActivitySection } from "@/app/tasks/components/task-activity";
import { defaultOrbSeed } from "@/lib/aurora-orb";

async function submitCommentWithHappyDomError() {
  const errorCalls = expectConsole("error", "");
  await userEvent.click(screen.getByRole("button", { name: "Submit" }));
  expect(errorCalls[0]?.[0]).toBeInstanceOf(DOMException);
  expect(errorCalls[0]?.[0]).toMatchObject({
    name: "NotFoundError",
    message: "The specified element is not owned by this form element",
  });
}

const {
  uploadTaskAttachmentMock,
  toastCustomMock,
  toastDismissMock,
  toastErrorMock,
} = vi.hoisted(() => ({
  uploadTaskAttachmentMock: vi.fn(),
  toastCustomMock: vi.fn(),
  toastDismissMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

// The task composer mounts DriveFilePicker, which calls useSession. The real
// better-auth session atom schedules a nanostores unmount timer that can fire
// after happy-dom tears down `window`.
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    refresh: vi.fn(),
  }),
}));

const highlightListMessageMock = vi.hoisted(() =>
  vi.fn((_list: string, _messageId: string) => true),
);

vi.mock("@/app/chat/utils/room-message-highlight", () => ({
  highlightListMessage: (list: string, messageId: string) =>
    highlightListMessageMock(list, messageId),
}));

vi.mock("next-intl", () => ({
  useTimeZone: () => "UTC",
  useLocale: () => "en",
  useFormatter: () => ({
    dateTime: () => "",
    number: (num: number) => num.toString(),
  }),
  useTranslations: () => {
    const labels: Record<string, string> = {
      authenticate: "Authenticate",
      jumpToRecent: "Jump to latest",
      copyCommentLink: "Copy link to comment",
      showOlderComments: "Show {count} older comments",
      "billingCta.upgradePlan": "Get more credits",
      "billingCta.addCredits": "Add credits",
      "billingCta.placeholder":
        "This task needs credits to continue. Open billing to proceed.",
      "billingCta.statusUnavailable": "This task is out of credits.",
      actionChargedCredits: "charged {credits} credits",
      actionTriedChargedCredits: "tried to charge {credits} credits",
      uploadFileErrorRetry: "Failed to upload file, please try again!",
      commentSendError: "Failed to post comment. Try again.",
      fileLabel: "File",
      "channelApp.sokosumi": "Sokosumi",
      "channelApp.slack": "Slack",
      "channelApp.teams": "Teams",
      "channelApp.email": "Email",
      "channelApp.linear": "Linear",
      "channelApp.github": "GitHub",
      "channelApp.whatsapp": "WhatsApp",
      "channelApp.telegram": "Telegram",
      "channelApp.signal": "Signal",
      "channelApp.discord": "Discord",
      "channelApp.chat": "Chat",
      "channelApp.unknown": "Unknown",
    };

    const translator = (
      key: string,
      values?: Record<string, string | number>,
    ) => {
      if (key === "originFromApp") {
        return `from ${values?.appName ?? ""}`.trim();
      }

      if (key === "actorSokoBotWithOwner") {
        return `${values?.assistant ?? ""} · ${values?.owner ?? ""}`.trim();
      }

      if (key === "showOlderComments") {
        return `Show ${values?.count ?? ""} older comments`.trim();
      }

      if (
        key === "actionChargedCredits" ||
        key === "actionTriedChargedCredits"
      ) {
        return (labels[key] ?? key).replace(
          "{credits}",
          String(values?.credits ?? ""),
        );
      }

      return labels[key] ?? key;
    };

    translator.raw = (key: string) => {
      if (key === "uploadingFile") {
        return "Uploading {fileName}";
      }

      if (key === "uploadingFiles") {
        return "Uploading {count} files";
      }

      return labels[key];
    };

    return translator;
  },
}));

const { createTaskCommentMock, loadOlderTaskActivityEventsMock, editorProps } =
  vi.hoisted(() => ({
    createTaskCommentMock: vi.fn(),
    loadOlderTaskActivityEventsMock: vi.fn(),
    editorProps: {
      current: null as null | {
        value: string;
        onChange: (value: string) => void;
        mentions?: Record<string, { value: string }>;
      },
    },
  }));

vi.mock("@/lib/actions/task/action", () => ({
  createTaskComment: createTaskCommentMock,
  loadOlderTaskActivityEvents: loadOlderTaskActivityEventsMock,
}));

vi.mock("@/components/chat/composer-wysiwyg-editor", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/chat/composer-wysiwyg-editor")
    >();
  return {
    ...actual,
    ComposerWysiwygEditor: (
      props: Parameters<typeof actual.ComposerWysiwygEditor>[0],
    ) => {
      editorProps.current = props;
      return <actual.ComposerWysiwygEditor {...props} />;
    },
  };
});

vi.mock("@/lib/utils/task-attachments.client", () => ({
  uploadTaskAttachment: (...args: unknown[]) =>
    uploadTaskAttachmentMock(...args),
}));

vi.mock("sonner", () => ({
  toast: {
    custom: (...args: unknown[]) => toastCustomMock(...args),
    dismiss: (...args: unknown[]) => toastDismissMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
    loading: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/components/expandable-markdown", () => ({
  ExpandableMarkdown: ({
    content,
    defaultOpen,
  }: {
    content: string;
    defaultOpen?: boolean;
  }) => <div data-default-open={String(Boolean(defaultOpen))}>{content}</div>,
}));

vi.mock("@/components/jobs/job-details/file-chip-with-metadata", () => ({
  FileChipWithMetadata: ({
    url,
    fileName,
  }: {
    url: string;
    fileName?: string | null;
  }) => <div>{fileName ?? url}</div>,
  FileChipMiniPreviewWithMetadata: ({ url }: { url: string }) => (
    <div>{url}</div>
  ),
}));

vi.mock("@/components/aurora-orb", () => ({
  AssistantOrb: ({
    seed,
    alt,
    animate,
  }: {
    seed: string | null;
    alt?: string;
    animate?: boolean;
  }) => (
    <div
      data-testid="assistant-orb"
      data-seed={seed ?? ""}
      data-animate={animate === false ? "false" : "true"}
      aria-label={alt}
    />
  ),
}));

function createEvent(
  id: string,
  {
    createdAt,
    status,
    comment = null,
    authenticationUrl = null,
    channel = Channel.SOKOSUMI,
    actor,
    userId = "user-1",
    user,
    coworkerId = null,
    coworker,
    sokoBotId = null,
    sokoBot,
    credits = null,
    transactionId = null,
  }: {
    createdAt: string;
    status: TaskEventStatus | null;
    comment?: string | null;
    authenticationUrl?: string | null;
    channel?: Channel;
    actor?: TaskEvent["actor"];
    userId?: string | null;
    user?: TaskEvent["user"];
    coworkerId?: string | null;
    coworker?: TaskEvent["coworker"];
    sokoBotId?: string | null;
    sokoBot?: TaskEvent["sokoBot"];
    credits?: number | null;
    transactionId?: string | null;
  },
): TaskEvent {
  const resolvedActor =
    actor !== undefined
      ? actor
      : sokoBotId && sokoBot
        ? {
            type: "sokoBot" as const,
            id: sokoBotId,
            sokoBot,
          }
        : coworkerId && coworker
          ? {
              type: "coworker" as const,
              id: coworkerId,
              coworker,
            }
          : userId && user
            ? {
                type: "user" as const,
                id: userId,
                user: {
                  id: user.id,
                  name: user.name,
                  image: user.image ?? null,
                },
              }
            : null;

  return {
    id,
    createdAt,
    updatedAt: createdAt,
    taskId: "task-1",
    status,
    comment,
    authenticationUrl,
    channel,
    origin: channel,
    actor: resolvedActor,
    userId,
    user,
    coworkerId,
    coworker,
    sokoBotId,
    sokoBot,
    transactionId,
    credits,
  } as unknown as TaskEvent;
}

const baseProps = {
  taskId: "task-1",
  title: "Activity",
  placeholder: "Write a comment...",
  submitLabel: "Submit",
  actorCoworkerLabel: "Coworker",
  actorUserLabel: "User",
  actorSokoBotLabel: "Assistant",
  actorSystemLabel: "System",
  actionCommentedLabel: "commented",
  actionUpdatedStatusLabel: "updated status",
  actionCreatedTaskLabel: "created the task",
  events: [] as TaskEvent[],
  taskFiles: [],
  currentUser: {
    id: "user-1",
    name: "User",
    image: null,
  },
  canComment: true,
};

describe("TaskActivitySection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function getHiddenFileInput(container: HTMLElement): HTMLInputElement {
    const input = container.querySelector('input[type="file"]');

    if (!(input instanceof HTMLInputElement)) {
      throw new Error("Expected a hidden file input");
    }

    return input;
  }

  function renderLatestUploadToast() {
    const renderToast = toastCustomMock.mock.calls.at(-1)?.[0];

    if (typeof renderToast !== "function") {
      throw new Error("Expected toast.custom to receive a render callback");
    }

    return render(renderToast("task-upload-toast"));
  }

  it("hides the composer in read-only mode", () => {
    render(<TaskActivitySection {...baseProps} canComment={false} />);

    expect(
      screen.queryByPlaceholderText("Write a comment..."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Submit" }),
    ).not.toBeInTheDocument();
  });

  it("does not show auth button when latest status is not AUTHENTICATION_REQUIRED", () => {
    const events: TaskEvent[] = [
      createEvent("older-auth", {
        createdAt: "2026-01-01T10:00:00.000Z",
        status: TaskStatus.AUTHENTICATION_REQUIRED,
        authenticationUrl: "https://example.com/auth",
      }),
      createEvent("latest-running", {
        createdAt: "2026-01-01T11:00:00.000Z",
        status: TaskStatus.RUNNING,
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(
      screen.queryByRole("link", { name: "Authenticate" }),
    ).not.toBeInTheDocument();
  });

  it("shows auth button when latest event is AUTHENTICATION_REQUIRED", () => {
    const events: TaskEvent[] = [
      createEvent("latest-status-auth", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.AUTHENTICATION_REQUIRED,
        authenticationUrl: "https://example.com/oauth/authorize",
      }),
      createEvent("older-comment", {
        createdAt: "2026-01-01T11:00:00.000Z",
        status: null,
        comment: "Looks good",
      }),
      createEvent("older-status-running", {
        createdAt: "2026-01-01T10:00:00.000Z",
        status: TaskStatus.RUNNING,
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    const authLink = screen.getByRole("link", { name: "Authenticate" });
    expect(authLink).toHaveAttribute(
      "href",
      "https://example.com/oauth/authorize",
    );
    expect(screen.getAllByRole("link", { name: "Authenticate" })).toHaveLength(
      1,
    );
  });

  it("does not show auth button when latest event is a comment", () => {
    const events: TaskEvent[] = [
      createEvent("latest-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "Looks good",
      }),
      createEvent("older-status-auth", {
        createdAt: "2026-01-01T11:00:00.000Z",
        status: TaskStatus.AUTHENTICATION_REQUIRED,
        authenticationUrl: "https://example.com/oauth/authorize",
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(
      screen.queryByRole("link", { name: "Authenticate" }),
    ).not.toBeInTheDocument();
  });

  it("renders a status dot instead of avatar for status-only events", () => {
    const events: TaskEvent[] = [
      createEvent("latest-running", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.RUNNING,
      }),
    ];

    render(
      <TaskActivitySection
        {...baseProps}
        events={events}
        userById={{
          "user-1": {
            name: "Alice",
            image: "https://example.com/alice.png",
          },
        }}
      />,
    );

    const dot = screen.getByTestId("status-dot-latest-running");
    expect(dot).toHaveClass("size-1.5");
    expect(dot).toHaveClass("bg-status-working");
    expect(
      screen.queryByRole("img", { name: "Alice" }),
    ).not.toBeInTheDocument();
  });

  it("frames a completed comment event as a card", () => {
    const events: TaskEvent[] = [
      createEvent("completed-with-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.COMPLETED,
        comment: "Task finished successfully.",
      }),
    ];

    const { container } = render(
      <TaskActivitySection {...baseProps} events={events} />,
    );

    const row = container.querySelector(".border-border");
    expect(row).toBeInTheDocument();
  });

  it("expands a completed comment's markdown by default", () => {
    const events: TaskEvent[] = [
      createEvent("completed-with-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.COMPLETED,
        comment: "Task finished successfully.",
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("Task finished successfully.")).toHaveAttribute(
      "data-default-open",
      "true",
    );
  });

  it("downloads a finished result as a PDF named after the Task", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("%PDF"),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download);
    });
    const events: TaskEvent[] = [
      createEvent("completed-with-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.COMPLETED,
        comment: [
          "## Plan by @agent-1",
          "",
          "- Newsletter",
          "- LinkedIn",
          "",
          "1. Draft",
          "2. Review",
          "",
          "| Channel | Budget |",
          "| --- | --- |",
          "| Ads | 500 |",
        ].join("\n"),
      }),
    ];
    render(
      <TaskActivitySection
        {...baseProps}
        events={events}
        agentNameById={new Map([["agent-1", "Writer"]])}
        taskName="Launch plan"
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "download" }));
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "exportAsPdf" }),
    );

    await waitFor(() => expect(saved).toEqual(["Launch plan.pdf"]));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/export/pdf");
    const { html, fileName } = JSON.parse(String(init?.body));
    expect(fileName).toBe("Launch plan");
    // A file opened outside Sokosumi gets the mention as a name, not an app link.
    expect(html).toContain("<h2>Plan by @Writer</h2>");
    expect(html).not.toContain("/agents/");
    expect(html).toMatch(/<ul>\s*<li>Newsletter<\/li>\s*<li>LinkedIn<\/li>/);
    expect(html).toMatch(/<ol>\s*<li>Draft<\/li>\s*<li>Review<\/li>/);
    expect(html).toMatch(/<table>[\s\S]*<th>Channel<\/th>[\s\S]*<td>500<\/td>/);
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("offers no download on a comment that is not the result", () => {
    const events: TaskEvent[] = [
      createEvent("running-with-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.RUNNING,
        comment: "Still working on it.",
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(
      screen.queryByRole("button", { name: "download" }),
    ).not.toBeInTheDocument();
  });

  it("links a result that has its own page in place of the export of its done comment", () => {
    const events: TaskEvent[] = [
      createEvent("completed-with-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.COMPLETED,
        comment: "The SEO audit is done. The Report follows as a file.",
      }),
    ];

    render(
      <TaskActivitySection
        {...baseProps}
        events={events}
        resultLink={{ href: "/seo?auditId=a1", label: "Open SEO audit" }}
      />,
    );

    expect(
      screen.getByRole("link", { name: "Open SEO audit" }),
    ).toHaveAttribute("href", "/seo?auditId=a1");
    expect(
      screen.queryByRole("button", { name: "download" }),
    ).not.toBeInTheDocument();
  });

  it("does not force-expand a non-completed comment's markdown", () => {
    const events: TaskEvent[] = [
      createEvent("running-with-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.RUNNING,
        comment: "Still working on it.",
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("Still working on it.")).toHaveAttribute(
      "data-default-open",
      "false",
    );
  });

  it("renders status dots for all status-only events", () => {
    const events: TaskEvent[] = [
      createEvent("latest-complete", {
        createdAt: "2026-01-01T13:00:00.000Z",
        status: TaskStatus.COMPLETED,
      }),
      createEvent("older-running", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.RUNNING,
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByTestId("status-dot-older-running")).toBeInTheDocument();
    expect(
      screen.getByTestId("status-dot-latest-complete"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("img", { name: "Alice" }),
    ).not.toBeInTheDocument();
  });

  it("renders embedded user data without relying on current session maps", () => {
    const events: TaskEvent[] = [
      createEvent("embedded-user-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "Left a note",
        userId: "user-2",
        user: {
          id: "user-2",
          name: "Ada Lovelace",
          image: null,
        },
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
  });

  it("prefers embedded coworker data over fallback coworker maps", () => {
    const events: TaskEvent[] = [
      createEvent("embedded-coworker-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "I handled this",
        userId: null,
        coworkerId: "cow-1",
        coworker: {
          id: "cow-1",
          name: "Ops Agent",
          image: null,
          slug: "ops-agent",
        },
      }),
    ];

    render(
      <TaskActivitySection
        {...baseProps}
        events={events}
        coworkerById={{
          "cow-1": {
            name: "Fallback Coworker",
            image: null,
          },
        }}
      />,
    );

    expect(screen.getByText("Ops Agent")).toBeInTheDocument();
    expect(screen.queryByText("Fallback Coworker")).not.toBeInTheDocument();
  });

  it("falls back to actor maps when embedded event actors are missing", () => {
    const events: TaskEvent[] = [
      createEvent("mapped-user-comment", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "Left a note",
        userId: "user-2",
      }),
    ];

    render(
      <TaskActivitySection
        {...baseProps}
        events={events}
        userById={{
          "user-2": {
            name: "Grace Hopper",
            image: null,
          },
        }}
      />,
    );

    expect(screen.getByText("Grace Hopper")).toBeInTheDocument();
  });

  it("renders extracted file and link sources for markdown comments", () => {
    const events: TaskEvent[] = [
      createEvent("latest-comment-with-sources", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment:
          "Please check [Report](https://example.com/report.pdf) and [Docs](https://docs.example.com/article).",
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getAllByText(/report\.pdf/i).length).toBeGreaterThanOrEqual(
      1,
    );
    expect(
      screen.getByRole("link", { name: /docs\.example\.com/i }),
    ).toHaveAttribute("href", "https://docs.example.com/article");
  });

  it("renders origin app text and icon alongside action", () => {
    const events: TaskEvent[] = [
      createEvent("latest-sokosumi", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "Posted in app",
        channel: Channel.SOKOSUMI,
      }),
      createEvent("older-email", {
        createdAt: "2026-01-01T11:00:00.000Z",
        status: null,
        comment: "Sent by email",
        channel: Channel.EMAIL,
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("from Sokosumi")).toBeInTheDocument();
    expect(screen.getByText("from Email")).toBeInTheDocument();
    expect(screen.getByLabelText("from Sokosumi")).toBeInTheDocument();
    expect(screen.getByLabelText("from Email")).toBeInTheDocument();
  });

  it("names no origin when the app is unknown", () => {
    const events: TaskEvent[] = [
      createEvent("created-unknown", {
        createdAt: "2026-01-01T10:00:00.000Z",
        status: TaskEventStatus.CREATED,
        channel: Channel.UNKNOWN,
      }),
      createEvent("status-unknown", {
        createdAt: "2026-01-01T10:00:00.001Z",
        status: TaskStatus.READY,
        channel: Channel.UNKNOWN,
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("created the task")).toBeInTheDocument();
    expect(screen.queryByText("from Unknown")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("from Unknown")).not.toBeInTheDocument();
  });

  it("uses created copy for CREATED events instead of a status update", () => {
    const events: TaskEvent[] = [
      createEvent("created-milestone", {
        createdAt: "2026-01-01T10:00:00.000Z",
        status: TaskEventStatus.CREATED,
      }),
      createEvent("initial-status", {
        createdAt: "2026-01-01T10:00:00.001Z",
        status: TaskStatus.READY,
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("created the task")).toBeInTheDocument();
    expect(screen.getByText("updated status")).toBeInTheDocument();
    expect(
      screen.queryByTestId("status-dot-created-milestone"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("status-dot-initial-status")).toBeInTheDocument();
  });

  it("uses charged credits as action for credit-only settled events", () => {
    const events: TaskEvent[] = [
      createEvent("credit-only-settled", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        credits: 5,
        transactionId: "txn_1",
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("charged 5 credits")).toBeInTheDocument();
    expect(screen.getAllByText("charged 5 credits")).toHaveLength(1);
    expect(screen.queryByText("updated status")).not.toBeInTheDocument();
  });

  it("treats blank comment as credit-only so charge copy is not duplicated", () => {
    const events: TaskEvent[] = [
      createEvent("blank-comment-charge", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "   ",
        credits: 4,
        transactionId: "txn_blank",
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("charged 4 credits")).toBeInTheDocument();
    expect(screen.getAllByText("charged 4 credits")).toHaveLength(1);
    expect(screen.queryByText("commented")).not.toBeInTheDocument();
  });

  it("shows tried to charge for pause events with credits and no transaction", () => {
    const events: TaskEvent[] = [
      createEvent("pause-charge-attempt", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.OUT_OF_CREDITS,
        credits: 3,
        transactionId: null,
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("updated status")).toBeInTheDocument();
    expect(screen.getByText("tried to charge 3 credits")).toBeInTheDocument();
  });

  it("shows charged line under comment when both comment and charge are present", () => {
    const events: TaskEvent[] = [
      createEvent("comment-with-charge", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "Shared update",
        credits: 2,
        transactionId: "txn_2",
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("commented")).toBeInTheDocument();
    expect(screen.getByText("Shared update")).toBeInTheDocument();
    expect(screen.getByText("charged 2 credits")).toBeInTheDocument();
  });

  describe("task creation event", () => {
    const owner = { name: "Ada Lovelace", image: null };

    it("says the actor created the task, with their avatar and the origin", () => {
      render(
        <TaskActivitySection
          {...baseProps}
          events={[
            createEvent("created", {
              createdAt: "2026-01-01T12:00:00.000Z",
              status: TaskEventStatus.CREATED,
              channel: Channel.SLACK,
              user: { id: "user-2", name: "Grace Hopper", image: null },
              userId: "user-2",
            }),
          ]}
        />,
      );

      expect(screen.getByText("Grace Hopper")).toBeInTheDocument();
      expect(screen.getByText("created the task")).toBeInTheDocument();
      expect(screen.getByText("from Slack")).toBeInTheDocument();
      expect(screen.queryByText("updated status")).not.toBeInTheDocument();
      // The actor's avatar (initials fallback), not a status dot.
      expect(screen.getByText("GH")).toBeInTheDocument();
      expect(
        screen.queryByTestId("status-dot-created"),
      ).not.toBeInTheDocument();
    });

    it("shows the assistant orb when an assistant created the task", () => {
      render(
        <TaskActivitySection
          {...baseProps}
          events={[
            createEvent("created", {
              createdAt: "2026-01-01T12:00:00.000Z",
              status: TaskEventStatus.CREATED,
              userId: null,
              coworkerId: null,
              sokoBotId: "orch-1",
              sokoBot: {
                id: "orch-1",
                name: "Hermes",
                avatarSeed: "orb:jewel-sky:user_123",
                avatarImageUrl: null,
                owner: { id: "user-1", name: "Ada Lovelace", image: null },
              },
            }),
          ]}
        />,
      );

      expect(screen.getByText("Hermes · Ada Lovelace")).toBeInTheDocument();
      expect(screen.getByTestId("assistant-orb")).toHaveAttribute(
        "data-seed",
        "orb:jewel-sky:user_123",
      );
      expect(
        screen.queryByTestId("status-dot-created"),
      ).not.toBeInTheDocument();
    });

    it("shows the task owner when the event has no actor", () => {
      render(
        <TaskActivitySection
          {...baseProps}
          taskOwnerId="user-9"
          userById={{ "user-9": owner }}
          events={[
            createEvent("created", {
              createdAt: "2026-01-01T12:00:00.000Z",
              status: TaskEventStatus.CREATED,
              userId: null,
            }),
          ]}
        />,
      );

      expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
      expect(screen.getByText("created the task")).toBeInTheDocument();
      expect(screen.queryByText("System")).not.toBeInTheDocument();
      // The owner's avatar stands in for the missing actor.
      expect(screen.getByText("AL")).toBeInTheDocument();
      expect(
        screen.queryByTestId("status-dot-created"),
      ).not.toBeInTheDocument();
    });

    it("keeps System for an actorless event that is not the creation", () => {
      render(
        <TaskActivitySection
          {...baseProps}
          taskOwnerId="user-9"
          userById={{ "user-9": owner }}
          events={[
            createEvent("later", {
              createdAt: "2026-01-01T12:00:00.000Z",
              status: TaskStatus.RUNNING,
              userId: null,
            }),
          ]}
        />,
      );

      expect(screen.getByText("System")).toBeInTheDocument();
      expect(screen.queryByText("Ada Lovelace")).not.toBeInTheDocument();
    });

    it("shows the creation, then the initial status change, in order", () => {
      render(
        <TaskActivitySection
          {...baseProps}
          events={[
            createEvent("created", {
              createdAt: "2026-01-01T12:00:00.000Z",
              status: TaskEventStatus.CREATED,
            }),
            createEvent("draft", {
              createdAt: "2026-01-01T12:00:00.001Z",
              status: TaskStatus.DRAFT,
            }),
          ]}
        />,
      );

      const created = screen.getByText("created the task");
      const changed = screen.getByText("updated status");
      expect(screen.getByText("DRAFT")).toBeInTheDocument();
      expect(
        created.compareDocumentPosition(changed) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        screen.queryByTestId("status-dot-created"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("status-dot-draft")).toBeInTheDocument();
    });

    it("still shows later status events as status changes", () => {
      render(
        <TaskActivitySection
          {...baseProps}
          events={[
            createEvent("created", {
              createdAt: "2026-01-01T12:00:00.000Z",
              status: TaskEventStatus.CREATED,
            }),
            createEvent("later", {
              createdAt: "2026-01-01T13:00:00.000Z",
              status: TaskStatus.RUNNING,
            }),
          ]}
        />,
      );

      expect(screen.getAllByText("created the task")).toHaveLength(1);
      expect(screen.getAllByText("updated status")).toHaveLength(1);
      expect(screen.getByText("RUNNING")).toBeInTheDocument();
    });
  });

  it("shows soko bot actor name with owner and orb for soko bot-authored events", () => {
    const events: TaskEvent[] = [
      createEvent("orch-event", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "Assistant update",
        userId: null,
        coworkerId: null,
        sokoBotId: "orch-1",
        sokoBot: {
          id: "orch-1",
          name: "Hermes",
          avatarSeed: "orb:jewel-sky:user_123",
          avatarImageUrl: null,
          owner: {
            id: "user-1",
            name: "Ada Lovelace",
            image: null,
          },
        },
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("Hermes · Ada Lovelace")).toBeInTheDocument();
    expect(screen.queryByText("System")).not.toBeInTheDocument();
    expect(screen.getByTestId("assistant-orb")).toHaveAttribute(
      "data-seed",
      "orb:jewel-sky:user_123",
    );
    expect(screen.getByTestId("assistant-orb")).toHaveAttribute(
      "data-animate",
      "false",
    );
  });

  it("falls back to the orb the bot wears everywhere else", () => {
    const events: TaskEvent[] = [
      createEvent("orch-null-seed", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "Unnamed orb update",
        userId: null,
        coworkerId: null,
        sokoBotId: "orch-1",
        sokoBot: {
          id: "orch-1",
          name: "Hermes",
          avatarSeed: null,
          avatarImageUrl: null,
          owner: {
            id: "user-1",
            name: "Ada Lovelace",
            image: null,
          },
        },
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("Hermes · Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByTestId("assistant-orb")).toHaveAttribute(
      "data-seed",
      defaultOrbSeed("user-1"),
    );
    expect(screen.getByTestId("assistant-orb")).toHaveAttribute(
      "data-animate",
      "false",
    );
    expect(screen.queryByText("HL")).not.toBeInTheDocument();
  });

  it("prefers nested actor over conflicting deprecated flat FKs", () => {
    const events: TaskEvent[] = [
      createEvent("nested-actor-wins", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.READY,
        actor: {
          type: "sokoBot",
          id: "orch-1",
          sokoBot: {
            id: "orch-1",
            name: "Hermes",
            avatarSeed: "orb:jewel-sky:user_123",
            avatarImageUrl: null,
            owner: {
              id: "user-1",
              name: "Ada Lovelace",
              image: null,
            },
          },
        },
        userId: "user-2",
        user: {
          id: "user-2",
          name: "Grace Hopper",
          image: null,
        },
        coworkerId: null,
        sokoBotId: "orch-1",
        sokoBot: {
          id: "orch-1",
          name: "Hermes",
          avatarSeed: "orb:jewel-sky:user_123",
          avatarImageUrl: null,
          owner: {
            id: "user-1",
            name: "Ada Lovelace",
            image: null,
          },
        },
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(screen.getByText("Hermes · Ada Lovelace")).toBeInTheDocument();
    expect(screen.queryByText("Grace Hopper")).not.toBeInTheDocument();
  });

  it("shows upgrade plan billing CTA for latest out-of-credits event on free plan", () => {
    const events: TaskEvent[] = [
      createEvent("latest-out-of-credits", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.OUT_OF_CREDITS,
      }),
    ];

    render(
      <TaskActivitySection {...baseProps} events={events} viewerPlan="free" />,
    );

    const cta = screen.getByRole("link", { name: "Get more credits" });
    expect(cta).toHaveAttribute("href", "/billing?tab=subscription");
    expect(
      screen.getByText(
        "This task needs credits to continue. Open billing to proceed.",
      ),
    ).toBeInTheDocument();
  });

  it("shows add-credits billing CTA for latest out-of-credits event on paid plan", () => {
    const events: TaskEvent[] = [
      createEvent("latest-out-of-credits", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.OUT_OF_CREDITS,
      }),
    ];

    render(
      <TaskActivitySection {...baseProps} events={events} viewerPlan="pro" />,
    );

    const cta = screen.getByRole("link", { name: "Add credits" });
    expect(cta).toHaveAttribute("href", "/billing?tab=credits");
  });

  it("shows out-of-credits status without billing CTA when plan is unavailable", () => {
    const events: TaskEvent[] = [
      createEvent("latest-out-of-credits", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.OUT_OF_CREDITS,
      }),
    ];

    render(
      <TaskActivitySection {...baseProps} events={events} viewerPlan={null} />,
    );

    expect(
      screen.getByText("This task is out of credits."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        "This task needs credits to continue. Open billing to proceed.",
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Get more credits" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Add credits" }),
    ).not.toBeInTheDocument();
  });

  it("does not show billing CTA for latest credits-topped-up event", () => {
    const events: TaskEvent[] = [
      createEvent("latest-credits-topped-up", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.CREDITS_TOPPED_UP,
      }),
    ];

    render(
      <TaskActivitySection {...baseProps} events={events} viewerPlan="pro" />,
    );

    expect(
      screen.queryByRole("link", { name: "Get more credits" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Add credits" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        "This task needs credits to continue. Open billing to proceed.",
      ),
    ).not.toBeInTheDocument();
  });

  it("does not show billing CTA when out-of-credits event is not latest", () => {
    const events: TaskEvent[] = [
      createEvent("latest-running", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.RUNNING,
      }),
      createEvent("older-out-of-credits", {
        createdAt: "2026-01-01T11:00:00.000Z",
        status: TaskStatus.OUT_OF_CREDITS,
      }),
    ];

    render(<TaskActivitySection {...baseProps} events={events} />);

    expect(
      screen.queryByRole("link", { name: "Get more credits" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Add credits" }),
    ).not.toBeInTheDocument();
  });

  it("shows upload progress toasts for comment attachments", async () => {
    const user = userEvent.setup();
    const file = new File(["report"], "report.pdf", {
      type: "application/pdf",
    });
    let resolveUpload: (() => void) | null = null;

    uploadTaskAttachmentMock.mockImplementation(
      (
        _taskId: string,
        _file: File,
        options?: {
          onUploadProgress?: (progress: {
            loaded: number;
            total: number;
            percentage: number;
          }) => void;
        },
      ) =>
        new Promise<string>((resolve) => {
          options?.onUploadProgress?.({
            loaded: 3,
            total: 6,
            percentage: 50,
          });
          resolveUpload = () => {
            options?.onUploadProgress?.({
              loaded: 6,
              total: 6,
              percentage: 100,
            });
            resolve("https://blob.example/report.pdf");
          };
        }),
    );

    const { container } = render(
      <TaskActivitySection {...baseProps} events={[]} />,
    );

    await user.upload(getHiddenFileInput(container), file);

    await waitFor(() => {
      expect(toastCustomMock).toHaveBeenCalled();
    });

    renderLatestUploadToast();

    expect(screen.getByText("Uploading report.pdf")).toBeInTheDocument();
    expect(screen.getAllByText("50%")).toHaveLength(2);
    expect(screen.getAllByText("3 B / 6 B")).toHaveLength(2);
    expect(toastDismissMock).not.toHaveBeenCalled();

    await act(async () => {
      resolveUpload?.();
    });

    await waitFor(() => {
      expect(toastDismissMock).toHaveBeenCalledTimes(1);
    });
  });

  it("dismisses the progress toast before showing comment upload errors", async () => {
    const user = userEvent.setup();
    const file = new File(["broken"], "broken.pdf", {
      type: "application/pdf",
    });

    uploadTaskAttachmentMock.mockImplementation(
      async (
        _taskId: string,
        _file: File,
        options?: {
          onUploadProgress?: (progress: {
            loaded: number;
            total: number;
            percentage: number;
          }) => void;
        },
      ) => {
        options?.onUploadProgress?.({
          loaded: 3,
          total: 6,
          percentage: 50,
        });
        throw new Error("Upload broke");
      },
    );

    const { container } = render(
      <TaskActivitySection {...baseProps} events={[]} />,
    );

    await user.upload(getHiddenFileInput(container), file);

    await waitFor(() => {
      expect(toastDismissMock).toHaveBeenCalledTimes(1);
      expect(toastErrorMock).toHaveBeenCalledWith("Upload broke");
    });

    expect(toastDismissMock.mock.invocationCallOrder[0]).toBeLessThan(
      toastErrorMock.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it("does not toast when in-progress comment uploads abort on unmount", async () => {
    const user = userEvent.setup();
    const file = new File(["report"], "report.pdf", {
      type: "application/pdf",
    });
    let abortSignal: AbortSignal | undefined;

    uploadTaskAttachmentMock.mockImplementation(
      (
        _taskId: string,
        _file: File,
        options?: {
          abortSignal?: AbortSignal;
          onUploadProgress?: (progress: {
            loaded: number;
            total: number;
            percentage: number;
          }) => void;
        },
      ) =>
        new Promise<string>((_resolve, reject) => {
          abortSignal = options?.abortSignal;
          options?.onUploadProgress?.({
            loaded: 3,
            total: 6,
            percentage: 50,
          });

          options?.abortSignal?.addEventListener(
            "abort",
            () => {
              reject(new DOMException("Upload canceled.", "AbortError"));
            },
            { once: true },
          );
        }),
    );

    const { container, unmount } = render(
      <TaskActivitySection {...baseProps} events={[]} />,
    );

    await user.upload(getHiddenFileInput(container), file);

    await waitFor(() => {
      expect(uploadTaskAttachmentMock).toHaveBeenCalledTimes(1);
      expect(abortSignal).toBeDefined();
    });

    await act(async () => {
      unmount();
    });

    await waitFor(() => {
      expect(abortSignal?.aborted).toBe(true);
      expect(toastDismissMock).toHaveBeenCalledTimes(1);
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  describe("workspace member mentions", () => {
    const members = [
      { id: "user-1", name: "User" },
      { id: "user-2", name: "Ada" },
    ];

    it("offers workspace members, excluding the viewer, in the @ picker", () => {
      render(
        <TaskActivitySection
          {...baseProps}
          agentNameById={new Map([["agent-1", "Writer"]])}
          mentionableUsers={members}
        />,
      );

      expect(editorProps.current?.mentions).toMatchObject({
        "agent-1": { value: "Writer" },
        "user-2": { value: "Ada" },
      });
      expect(editorProps.current?.mentions).not.toHaveProperty("user-1");
    });

    it("does not send the viewer when they @ themselves", async () => {
      // happy-dom bug: requestSubmit() sets event.submitter to the form, not null,
      // so React's new FormData(form, submitter) throws.
      // https://github.com/capricorn86/happy-dom/issues/2438
      createTaskCommentMock.mockResolvedValue(undefined);
      render(<TaskActivitySection {...baseProps} mentionableUsers={members} />);

      act(() => {
        editorProps.current?.onChange("joining @user-1:user");
      });
      await submitCommentWithHappyDomError();

      await waitFor(() => {
        expect(createTaskCommentMock).toHaveBeenCalledWith({
          taskId: "task-1",
          comment: "joining @user-1:user",
          mentionedUserIds: [],
        });
      });
    });

    it("sends mentioned workspace members with the comment", async () => {
      // happy-dom bug: requestSubmit() sets event.submitter to the form, not null,
      // so React's new FormData(form, submitter) throws.
      // https://github.com/capricorn86/happy-dom/issues/2438
      createTaskCommentMock.mockResolvedValue(undefined);
      render(
        <TaskActivitySection
          {...baseProps}
          agentNameById={new Map([["agent-1", "Writer"]])}
          mentionableUsers={members}
        />,
      );

      act(() => {
        editorProps.current?.onChange(
          "Thanks @user-2:ada and @agent-1:writer, again @user-2:ada",
        );
      });
      await submitCommentWithHappyDomError();

      await waitFor(() => {
        expect(createTaskCommentMock).toHaveBeenCalledWith({
          taskId: "task-1",
          comment: "Thanks @user-2:ada and @agent-1:writer, again @user-2:ada",
          mentionedUserIds: ["user-2"],
        });
      });
    });

    it("does not send human mentions when mentionableUsers is empty", async () => {
      // happy-dom bug: requestSubmit() sets event.submitter to the form, not null,
      // so React's new FormData(form, submitter) throws.
      // https://github.com/capricorn86/happy-dom/issues/2438
      createTaskCommentMock.mockResolvedValue(undefined);
      render(
        <TaskActivitySection
          {...baseProps}
          agentNameById={new Map([["agent-1", "Writer"]])}
          mentionableUsers={[]}
        />,
      );

      act(() => {
        editorProps.current?.onChange("Thanks @user-2:ada");
      });
      await submitCommentWithHappyDomError();

      await waitFor(() => {
        expect(createTaskCommentMock).toHaveBeenCalledWith({
          taskId: "task-1",
          comment: "Thanks @user-2:ada",
          mentionedUserIds: [],
        });
      });
    });

    it("renders a mentioned member by name in the comment", () => {
      render(
        <TaskActivitySection
          {...baseProps}
          mentionableUsers={members}
          events={[
            createEvent("event-1", {
              createdAt: "2026-03-01T00:00:00.000Z",
              status: null,
              comment: "cc @user-2:ada",
            }),
          ]}
        />,
      );

      expect(screen.getByText("cc @Ada")).toBeInTheDocument();
    });
  });

  it("renders events oldest to newest with composer below the list", () => {
    const events: TaskEvent[] = [
      createEvent("older", {
        createdAt: "2026-01-01T10:00:00.000Z",
        status: null,
        comment: "First",
      }),
      createEvent("newer", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "Second",
      }),
    ];

    const { container } = render(
      <TaskActivitySection {...baseProps} events={events} />,
    );

    const comments = screen.getAllByText(/First|Second/);
    expect(comments[0]).toHaveTextContent("First");
    expect(comments[1]).toHaveTextContent("Second");

    const section = container.querySelector("section");
    expect(section).toBeTruthy();
    const children = [...(section?.children ?? [])];
    const listIndex = children.findIndex((el) =>
      el.hasAttribute("data-chat-message-list"),
    );
    const formIndex = children.findIndex((el) => el.tagName === "FORM");
    expect(listIndex).toBeGreaterThan(-1);
    expect(formIndex).toBeGreaterThan(listIndex);
  });

  it("groups comments when commentCount is greater than 5", () => {
    const events: TaskEvent[] = Array.from({ length: 6 }, (_, i) =>
      createEvent(`c${i}`, {
        createdAt: `2026-01-01T0${i}:00:00.000Z`,
        status: null,
        comment: `Comment ${i}`,
      }),
    );

    render(
      <TaskActivitySection {...baseProps} events={events} commentCount={6} />,
    );

    expect(
      screen.getByRole("button", { name: "Show 1 older comments" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Comment 0")).not.toBeInTheDocument();
    expect(screen.getByText("Comment 5")).toBeInTheDocument();
  });

  it("shows Jump to latest and lands on the latest comment", async () => {
    highlightListMessageMock.mockReturnValue(true);
    const events: TaskEvent[] = [
      createEvent("c1", {
        createdAt: "2026-01-01T10:00:00.000Z",
        status: null,
        comment: "Old",
      }),
      createEvent("c2", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: null,
        comment: "Latest",
      }),
    ];

    render(
      <TaskActivitySection
        {...baseProps}
        events={events}
        latestCommentId="c2"
      />,
    );

    const jump = screen.getByRole("button", { name: "Jump to latest" });
    expect(
      screen.getByRole("heading", { name: "Activity" }).parentElement,
    ).toContainElement(jump);

    await userEvent.click(jump);

    expect(highlightListMessageMock).toHaveBeenCalledWith(
      "task-activity",
      "c2",
    );
  });

  it("hides Jump to latest when there are no comments", () => {
    render(
      <TaskActivitySection
        {...baseProps}
        events={[
          createEvent("status", {
            createdAt: "2026-01-01T10:00:00.000Z",
            status: TaskStatus.RUNNING,
          }),
        ]}
        commentCount={0}
        latestCommentId={null}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Jump to latest" }),
    ).not.toBeInTheDocument();
  });

  it("loads older Core pages when expanding a comment group", async () => {
    loadOlderTaskActivityEventsMock.mockResolvedValue({
      ok: true,
      value: [
        createEvent("c0", {
          createdAt: "2026-01-01T00:00:00.000Z",
          status: null,
          comment: "Oldest",
        }),
      ],
    });

    const events: TaskEvent[] = Array.from({ length: 3 }, (_, i) =>
      createEvent(`c${i + 5}`, {
        createdAt: `2026-01-01T1${i}:00:00.000Z`,
        status: null,
        comment: `Comment ${i + 5}`,
      }),
    );

    render(
      <TaskActivitySection {...baseProps} events={events} commentCount={8} />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Show 5 older comments/ }),
    );

    await waitFor(() => {
      expect(loadOlderTaskActivityEventsMock).toHaveBeenCalledWith({
        taskId: "task-1",
        untilEventId: "c5",
      });
    });
  });

  it("places auth CTA on the chronologically latest matching event", () => {
    const events: TaskEvent[] = [
      createEvent("older-running", {
        createdAt: "2026-01-01T10:00:00.000Z",
        status: TaskStatus.RUNNING,
      }),
      createEvent("latest-auth", {
        createdAt: "2026-01-01T12:00:00.000Z",
        status: TaskStatus.AUTHENTICATION_REQUIRED,
        authenticationUrl: "https://example.com/oauth",
      }),
    ];

    const { container } = render(
      <TaskActivitySection {...baseProps} events={events} />,
    );

    const authLink = screen.getByRole("link", { name: "Authenticate" });
    const row = authLink.closest("[data-message-id]");
    expect(row).toHaveAttribute("data-message-id", "latest-auth");
    expect(container.querySelectorAll("[data-message-id]").length).toBe(2);
  });

  it("keeps expanded older comments after events prop refresh", async () => {
    loadOlderTaskActivityEventsMock.mockResolvedValue({
      ok: true,
      value: [
        createEvent("c0", {
          createdAt: "2026-01-01T00:00:00.000Z",
          status: null,
          comment: "Oldest",
        }),
      ],
    });

    const truncatedFeed: TaskEvent[] = Array.from({ length: 3 }, (_, i) =>
      createEvent(`c${i + 5}`, {
        createdAt: `2026-01-01T1${i}:00:00.000Z`,
        status: null,
        comment: `Comment ${i + 5}`,
      }),
    );

    const { rerender } = render(
      <TaskActivitySection
        {...baseProps}
        events={truncatedFeed}
        commentCount={8}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Show 5 older comments/ }),
    );

    await waitFor(() => {
      expect(screen.getByText("Oldest")).toBeInTheDocument();
    });

    rerender(
      <TaskActivitySection
        {...baseProps}
        events={[...truncatedFeed]}
        commentCount={8}
      />,
    );

    expect(screen.getByText("Oldest")).toBeInTheDocument();
  });

  it("does not leak expanded events across taskId changes", async () => {
    loadOlderTaskActivityEventsMock.mockResolvedValue({
      ok: true,
      value: [
        createEvent("c0", {
          createdAt: "2026-01-01T00:00:00.000Z",
          status: null,
          comment: "Oldest",
        }),
      ],
    });

    const truncatedFeed: TaskEvent[] = Array.from({ length: 3 }, (_, i) =>
      createEvent(`c${i + 5}`, {
        createdAt: `2026-01-01T1${i}:00:00.000Z`,
        status: null,
        comment: `Comment ${i + 5}`,
      }),
    );

    const { rerender } = render(
      <TaskActivitySection
        {...baseProps}
        taskId="task-1"
        events={truncatedFeed}
        commentCount={8}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Show 5 older comments/ }),
    );

    await waitFor(() => {
      expect(screen.getByText("Oldest")).toBeInTheDocument();
    });

    const otherTaskEvents: TaskEvent[] = [
      createEvent("other-c1", {
        createdAt: "2026-02-01T10:00:00.000Z",
        status: null,
        comment: "Other task comment",
      }),
    ];

    rerender(
      <TaskActivitySection
        {...baseProps}
        taskId="task-2"
        events={otherTaskEvents}
        commentCount={1}
        latestCommentId="other-c1"
      />,
    );

    expect(screen.queryByText("Oldest")).not.toBeInTheDocument();
    expect(screen.getByText("Other task comment")).toBeInTheDocument();
  });

  it("keeps expand control when older-page load fails", async () => {
    loadOlderTaskActivityEventsMock.mockResolvedValue({
      ok: false,
      error: { code: "UNKNOWN", message: "nope" },
    });

    const events: TaskEvent[] = Array.from({ length: 3 }, (_, i) =>
      createEvent(`c${i + 5}`, {
        createdAt: `2026-01-01T1${i}:00:00.000Z`,
        status: null,
        comment: `Comment ${i + 5}`,
      }),
    );

    render(
      <TaskActivitySection {...baseProps} events={events} commentCount={8} />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Show 5 older comments/ }),
    );

    await waitFor(() => {
      expect(loadOlderTaskActivityEventsMock).toHaveBeenCalled();
    });

    expect(
      screen.getByRole("button", { name: /Show 5 older comments/ }),
    ).toBeInTheDocument();
  });

  it("jumps to an optimistic comment before refresh", async () => {
    // happy-dom bug: requestSubmit() sets event.submitter to the form, not null,
    // so React's new FormData(form, submitter) throws.
    // https://github.com/capricorn86/happy-dom/issues/2438
    highlightListMessageMock.mockReturnValue(true);
    const sent = Promise.withResolvers<void>();
    createTaskCommentMock.mockReturnValue(sent.promise);

    render(<TaskActivitySection {...baseProps} latestCommentId="c-old" />);

    act(() => {
      editorProps.current?.onChange("Brand new");
    });
    await submitCommentWithHappyDomError();

    await waitFor(() => {
      expect(screen.getByText("Brand new")).toBeInTheDocument();
    });

    await userEvent.click(
      screen.getByRole("button", { name: "Jump to latest" }),
    );

    expect(highlightListMessageMock).toHaveBeenCalled();
    const targetId = highlightListMessageMock.mock.calls.at(-1)?.[1];
    expect(String(targetId)).toMatch(/^optimistic:/);
    // A send left pending holds every later transition in this worker.
    await act(async () => sent.resolve());
  });

  it("restores the draft when the comment fails to send", async () => {
    // happy-dom bug: requestSubmit() sets event.submitter to the form, not null,
    // so React's new FormData(form, submitter) throws.
    // https://github.com/capricorn86/happy-dom/issues/2438
    createTaskCommentMock.mockRejectedValue(new Error("offline"));
    const { container } = render(<TaskActivitySection {...baseProps} />);

    act(() => {
      editorProps.current?.onChange("Keep me");
    });
    await submitCommentWithHappyDomError();

    await waitFor(() => {
      expect(createTaskCommentMock).toHaveBeenCalled();
      expect(editorProps.current?.value).toBe("Keep me");
    });
    expect(
      container.querySelector('[data-message-id^="optimistic:"]'),
    ).toBeNull();
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Failed to post comment. Try again.",
    );
  });

  it("merges text typed during a failed send with the restored draft", async () => {
    // happy-dom bug: requestSubmit() sets event.submitter to the form, not null,
    // so React's new FormData(form, submitter) throws.
    // https://github.com/capricorn86/happy-dom/issues/2438
    let rejectSend!: (error: Error) => void;
    createTaskCommentMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectSend = reject;
        }),
    );
    render(<TaskActivitySection {...baseProps} />);

    act(() => {
      editorProps.current?.onChange("Original");
    });
    await submitCommentWithHappyDomError();

    await waitFor(() => {
      expect(createTaskCommentMock).toHaveBeenCalled();
      expect(editorProps.current?.value).toBe("");
    });

    act(() => {
      editorProps.current?.onChange("Typed while pending");
    });

    await act(async () => {
      rejectSend(new Error("offline"));
    });

    await waitFor(() => {
      expect(editorProps.current?.value).toBe("Original\nTyped while pending");
    });
  });

  it("resets activity state and shows fresh events when taskId changes", () => {
    const firstEvents: TaskEvent[] = [
      createEvent("task-1-comment", {
        createdAt: "2026-01-01T10:00:00.000Z",
        status: null,
        comment: "First task comment",
      }),
    ];
    const secondEvents: TaskEvent[] = [
      {
        ...createEvent("task-2-comment", {
          createdAt: "2026-01-02T10:00:00.000Z",
          status: null,
          comment: "Second task comment",
        }),
        taskId: "task-2",
      },
    ];

    const { rerender } = render(
      <TaskActivitySection
        {...baseProps}
        taskId="task-1"
        events={firstEvents}
      />,
    );

    expect(screen.getByText("First task comment")).toBeInTheDocument();

    rerender(
      <TaskActivitySection
        {...baseProps}
        taskId="task-2"
        events={secondEvents}
      />,
    );

    expect(screen.queryByText("First task comment")).not.toBeInTheDocument();
    expect(screen.getByText("Second task comment")).toBeInTheDocument();
  });

  describe("link to a comment", () => {
    afterEach(() => {
      window.history.replaceState(null, "", "/");
    });

    it("copies a link to the comment on this Task page", async () => {
      window.history.replaceState(null, "", "/tasks/SOK-1-launch");
      const user = userEvent.setup();
      render(
        <TaskActivitySection
          {...baseProps}
          events={[
            createEvent("status", {
              createdAt: "2026-01-01T09:00:00.000Z",
              status: TaskStatus.RUNNING,
            }),
            createEvent("c1", {
              createdAt: "2026-01-01T10:00:00.000Z",
              status: null,
              comment: "Use the blue logo",
            }),
          ]}
        />,
      );

      const buttons = screen.getAllByRole("button", {
        name: "Copy link to comment",
      });
      expect(buttons).toHaveLength(1);
      await user.click(buttons[0]);

      await expect(navigator.clipboard.readText()).resolves.toBe(
        `${window.location.origin}/tasks/SOK-1-launch#comment-c1`,
      );
    });

    it("opens a link to a folded comment: loads older comments and lands on it", async () => {
      window.history.replaceState(null, "", "/tasks/SOK-1#comment-c0");
      highlightListMessageMock.mockReturnValueOnce(false).mockReturnValue(true);
      loadOlderTaskActivityEventsMock.mockResolvedValue({
        ok: true,
        value: [
          createEvent("c0", {
            createdAt: "2026-01-01T00:00:00.000Z",
            status: null,
            comment: "Oldest",
          }),
        ],
      });
      const events: TaskEvent[] = Array.from({ length: 3 }, (_, i) =>
        createEvent(`c${i + 5}`, {
          createdAt: `2026-01-01T1${i}:00:00.000Z`,
          status: null,
          comment: `Comment ${i + 5}`,
        }),
      );

      render(
        <TaskActivitySection {...baseProps} events={events} commentCount={8} />,
      );

      await waitFor(() => {
        expect(loadOlderTaskActivityEventsMock).toHaveBeenCalledWith({
          taskId: "task-1",
          untilEventId: "c5",
        });
      });
      await waitFor(() => {
        expect(highlightListMessageMock).toHaveBeenLastCalledWith(
          "task-activity",
          "c0",
        );
      });
      expect(await screen.findByText("Oldest")).toBeInTheDocument();
    });

    function comments(ids: string[]) {
      return ids.map((id, i) =>
        createEvent(id, {
          createdAt: `2026-01-01T1${i}:00:00.000Z`,
          status: null,
          comment: `Comment ${id}`,
        }),
      );
    }

    it("moves focus to the comment it lands on", async () => {
      window.history.replaceState(null, "", "/tasks/SOK-1#comment-c2");
      highlightListMessageMock.mockReturnValue(true);

      const { container } = render(
        <TaskActivitySection
          {...baseProps}
          events={comments(["c1", "c2", "c3"])}
        />,
      );

      await waitFor(() => {
        expect(document.activeElement).toBe(
          container.querySelector('[data-message-id="c2"]'),
        );
      });
    });

    it("keeps a keyboard focus ring on comment rows after the mark fades", () => {
      const { container } = render(
        <TaskActivitySection {...baseProps} events={comments(["c1"])} />,
      );

      const row = container.querySelector('[data-message-id="c1"]');
      expect(row).toHaveAttribute("tabindex", "-1");
      expect(row?.className).toContain("focus-visible:ring-2");
      // The landing rail and wash are positioned against the row itself.
      expect(row?.className).toMatch(/\brelative\b/);
      expect(row?.className).toMatch(/\bisolate\b/);
    });

    it("shows no focus ring after a click or fresh load lands on a comment", async () => {
      window.history.replaceState(null, "", "/tasks/SOK-1#comment-c2");
      highlightListMessageMock.mockReturnValue(true);
      const focus = vi.spyOn(HTMLElement.prototype, "focus");

      render(
        <TaskActivitySection
          {...baseProps}
          events={comments(["c1", "c2", "c3"])}
        />,
      );

      await waitFor(() => {
        expect(focus).toHaveBeenCalledWith({
          preventScroll: true,
          focusVisible: false,
        });
      });
    });

    it("keeps the focus ring when the reader followed the link by keyboard", async () => {
      window.history.replaceState(null, "", "/tasks/SOK-1");
      highlightListMessageMock.mockReturnValue(true);
      render(
        <TaskActivitySection
          {...baseProps}
          events={comments(["c1", "c2", "c3"])}
        />,
      );
      const link = document.createElement("a");
      link.href = "#comment-c2";
      document.body.append(link);
      link.focus();
      const matches = Element.prototype.matches;
      vi.spyOn(Element.prototype, "matches").mockImplementation(function (
        this: Element,
        selector: string,
      ) {
        return selector === ":focus-visible"
          ? this === link
          : matches.call(this, selector);
      });
      const focus = vi.spyOn(HTMLElement.prototype, "focus");

      act(() => {
        window.history.replaceState(null, "", "/tasks/SOK-1#comment-c2");
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });

      await waitFor(() => {
        expect(focus).toHaveBeenCalledWith({
          preventScroll: true,
          focusVisible: true,
        });
      });
      link.remove();
    });

    it("unfolds a loaded comment without asking Core for older ones", async () => {
      window.history.replaceState(null, "", "/tasks/SOK-1#comment-c0");
      highlightListMessageMock.mockReturnValueOnce(false).mockReturnValue(true);

      render(
        <TaskActivitySection
          {...baseProps}
          events={comments(["c0", "c1", "c2", "c3", "c4", "c5"])}
          commentCount={6}
        />,
      );

      await waitFor(() => {
        expect(highlightListMessageMock).toHaveBeenLastCalledWith(
          "task-activity",
          "c0",
        );
      });
      expect(screen.getByText("Comment c0")).toBeInTheDocument();
      expect(loadOlderTaskActivityEventsMock).not.toHaveBeenCalled();
    });

    it("leaves the thread folded for a comment the Task does not hold", async () => {
      window.history.replaceState(null, "", "/tasks/SOK-1#comment-gone");
      highlightListMessageMock.mockReturnValue(false);
      loadOlderTaskActivityEventsMock.mockResolvedValue({
        ok: true,
        value: comments(["c0"]),
      });

      render(
        <TaskActivitySection
          {...baseProps}
          events={comments(["c5", "c6", "c7"])}
          commentCount={8}
        />,
      );

      await waitFor(() => {
        expect(loadOlderTaskActivityEventsMock).toHaveBeenCalled();
      });
      await act(async () => {});
      expect(
        screen.getByRole("button", { name: /older comments/ }),
      ).toBeInTheDocument();
      expect(highlightListMessageMock).toHaveBeenCalledTimes(1);
    });

    it("does not ask Core when every comment is loaded and the id is unknown", () => {
      window.history.replaceState(null, "", "/tasks/SOK-1#comment-gone");
      highlightListMessageMock.mockReturnValue(false);

      render(
        <TaskActivitySection
          {...baseProps}
          events={comments(["c1", "c2"])}
          commentCount={2}
        />,
      );

      expect(loadOlderTaskActivityEventsMock).not.toHaveBeenCalled();
    });

    it("keeps the newer jump when an older lookup resolves later", async () => {
      window.history.replaceState(null, "", "/tasks/SOK-1#comment-c0");
      const slow = Promise.withResolvers<{ ok: true; value: TaskEvent[] }>();
      loadOlderTaskActivityEventsMock.mockReturnValue(slow.promise);
      highlightListMessageMock.mockImplementation(
        (_list: string, id: string) => id !== "c0",
      );

      render(
        <TaskActivitySection
          {...baseProps}
          events={comments(["c5", "c6", "c7"])}
          commentCount={4}
        />,
      );
      await waitFor(() => {
        expect(loadOlderTaskActivityEventsMock).toHaveBeenCalled();
      });

      act(() => {
        window.history.replaceState(null, "", "/tasks/SOK-1#comment-c6");
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      await waitFor(() => {
        expect(highlightListMessageMock).toHaveBeenLastCalledWith(
          "task-activity",
          "c6",
        );
      });

      highlightListMessageMock.mockReturnValue(true);
      await act(async () => {
        slow.resolve({ ok: true, value: comments(["c0"]) });
      });

      expect(highlightListMessageMock).toHaveBeenLastCalledWith(
        "task-activity",
        "c6",
      );
      expect(
        highlightListMessageMock.mock.calls.filter(([, id]) => id === "c0"),
      ).toHaveLength(1);
    });
  });
});
