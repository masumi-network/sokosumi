import { CHAT_ROOM_MESSAGE_CONTENT_TOO_LONG_MESSAGE } from "@sokosumi/utils";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { copyMock } = vi.hoisted(() => ({
  copyMock: vi.fn().mockResolvedValue(undefined),
}));

import type {
  ChatRoomCoworkerParticipant,
  ChatRoomMessage,
} from "@sokosumi/core-client";
import { OUTBOUND_PENDING_SPINNER_DELAY_MS } from "@/app/chat/utils/outbound-room-message";
import { ChatMessageRow } from "./room-message-row";

const { routerPushMock, saveActionMock, toastMock } = vi.hoisted(() => ({
  routerPushMock: vi.fn(),
  saveActionMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/app/chat/actions", () => ({
  saveRoomMessageAction: saveActionMock,
}));

vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("./soko-bot-uncertain-actions", () => ({
  SokoBotUncertainActions: () => <div data-testid="uncertain-actions" />,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPushMock }),
}));

vi.mock("next-intl", () => ({
  useFormatter: () => ({
    dateTime: (value: Date | string) => `dt:${new Date(value).toISOString()}`,
  }),
  useTranslations: (namespace?: string) => {
    return (key: string, values?: Record<string, unknown>) => {
      if (key === "Reactions.whoReacted" && values) {
        const names = String(values.names ?? "");
        const more = Number(values.more ?? 0);
        return more > 0 ? `${names}, and ${more} more` : names;
      }
      if (key === "Reactions.andMore" && values) {
        return `and ${values.count} more`;
      }
      if (key === "jump" && values) {
        return `Jump to message from ${values.author}`;
      }
      if (key === "position" && values) {
        return `${values.current} / ${values.total}`;
      }
      if (key === "coworkerSender" && values) {
        return `${values.name} (Coworker)`;
      }
      if (key === "sokoBotSender" && values) {
        return `${values.name} (Soko Bot)`;
      }
      if (key === "MentionAll.label") {
        return "Everyone";
      }
      if (key === "showMore") {
        return namespace === "App.Channels.Message" ? "Show more" : "More";
      }
      if (key === "showLess") {
        return namespace === "App.Channels.Message" ? "Show less" : "Less";
      }
      if (key === "openLink" && values) {
        return `Open link preview: ${values.title}`;
      }
      if (key === "remove" && values) {
        return `Remove link preview: ${values.title}`;
      }
      if (key === "imageAlt" && values) {
        return `Preview image for ${values.title}`;
      }
      if (key === "reasoning.thoughtForDuration" && values?.duration != null) {
        return `Thought for ${String(values.duration)}`;
      }
      if (key === "Edit.editedAt" && values?.when != null) {
        return `Edited ${String(values.when)}`;
      }
      if (
        key === "composerTooLong" &&
        values?.count != null &&
        values.max != null
      ) {
        return `composerTooLong ${String(values.count)}/${String(values.max)}`;
      }
      if (
        key === "composerCharacterCount" &&
        values?.count != null &&
        values.max != null
      ) {
        return `composerCharacterCount ${String(values.count)}/${String(values.max)}`;
      }
      return key;
    };
  },
}));

const { markdownRenders } = vi.hoisted(() => ({
  markdownRenders: { count: 0 },
}));

vi.mock("@/components/markdown", () => ({
  default: ({
    children,
    embedImageLinks,
  }: {
    children: ReactNode;
    embedImageLinks?: boolean;
  }) => {
    markdownRenders.count += 1;
    return (
      <span data-embed-image-links={embedImageLinks ? "true" : undefined}>
        {children}
      </span>
    );
  },
}));

vi.mock("@/components/chat/result-previews", () => ({
  ResultPreviews: () => null,
}));

vi.mock("@/components/ui/file-chip-mini-preview", () => ({
  FileChipMiniPreviewFrame: ({
    fileName,
    sizeClass,
    variant,
    onOpenImage,
  }: {
    fileName: string;
    url: string;
    sizeClass?: string;
    variant?: "thumb" | "large";
    onOpenImage: () => void;
  }) => (
    <button
      type="button"
      data-testid="chip"
      data-variant={variant ?? "thumb"}
      data-size-class={sizeClass ?? ""}
      onClick={onOpenImage}
    >
      {fileName}
    </button>
  ),
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: ReactNode }) => (
    <div role="tooltip">{children}</div>
  ),
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/hooks/use-clipboard", () => ({
  copyTextWithToast: copyMock,
  useClipboard: () => ({
    copied: false,
    copy: copyMock,
    reset: vi.fn(),
  }),
}));

function userMessage(
  overrides: Partial<ChatRoomMessage> = {},
): ChatRoomMessage {
  return {
    id: "message-1",
    roomId: "room-1",
    parentMessageId: null,
    content: "Hello",
    createdAt: new Date("2026-07-01T14:35:00.000Z"),
    editedAt: null,
    pinnedAt: null,
    deletedAt: null,
    mentions: [],
    reactions: [],
    threadReplyCount: 0,
    threadLastReplyAt: null,
    metadata: null,
    quote: null,
    membership: null,
    groupNameChange: null,
    unfurls: null,
    sender: {
      type: "user",
      user: {
        id: "user-1",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
    },
    ...overrides,
  };
}

function coworkerMessage(
  overrides: Partial<ChatRoomMessage> = {},
): ChatRoomMessage {
  return {
    ...userMessage(overrides),
    sender: {
      type: "coworker",
      coworker: {
        id: "cow-1",
        name: "Jamal",
        slug: "jamal",
        caption: null,
        image: null,
        presence: "online",
      },
    },
  };
}

function sokoBotMessage(
  overrides: Partial<ChatRoomMessage> = {},
): ChatRoomMessage {
  return {
    ...userMessage(overrides),
    sender: {
      type: "sokoBot",
      sokoBot: {
        id: "bot-1",
        name: "Joseph",
        caption: null,
        image: null,
        avatarSeed: "seed-1",
        ownerUserId: "user-1",
        scope: "personal",
        sharedRoomId: null,
        presence: "online",
      },
    },
  };
}

function renderRow({
  message = userMessage(),
  isContinuation = false,
  isFirstOfDay = false,
  onQuote,
  onPin,
  showPinButton,
  currentUserId,
  onStartEdit,
  onDelete,
  onRemoveUnfurl,
  onRetryOutbound,
  onRetryMention,
  onRemoveOutbound,
  onJumpToQuotedMessage,
  onSendToSelf,
  onReplyPrivately,
  isSelfDirect,
  showOutboundSentTick = false,
  isEditing = false,
  editDraft = "",
  onEditDraftChange,
  onCancelEdit,
  onSaveEdit,
  isSavingEdit = false,
  isSaving,
  coworkersById = new Map(),
  usersById,
  isPinned,
  canReact = true,
}: {
  message?: ChatRoomMessage;
  isPinned?: boolean;
  canReact?: boolean;
  isContinuation?: boolean;
  isFirstOfDay?: boolean;
  onQuote?: (message: ChatRoomMessage) => void;
  onPin?: (message: ChatRoomMessage) => void;
  showPinButton?: boolean;
  currentUserId?: string;
  onStartEdit?: (message: ChatRoomMessage) => void;
  onDelete?: (message: ChatRoomMessage) => void;
  onRemoveUnfurl?: (message: ChatRoomMessage, url: string) => void;
  onRetryOutbound?: (message: ChatRoomMessage) => void;
  onRetryMention?: (message: ChatRoomMessage) => void;
  onRemoveOutbound?: (message: ChatRoomMessage) => void;
  onJumpToQuotedMessage?: (messageId: string) => void;
  onSendToSelf?: (message: ChatRoomMessage) => void;
  onReplyPrivately?: (message: ChatRoomMessage) => void;
  isSelfDirect?: boolean;
  showOutboundSentTick?: boolean;
  isEditing?: boolean;
  editDraft?: string;
  onEditDraftChange?: (value: string) => void;
  onCancelEdit?: () => void;
  onSaveEdit?: (content?: string) => void;
  isSavingEdit?: boolean;
  isSaving?: boolean;
  coworkersById?: Map<string, ChatRoomCoworkerParticipant>;
  usersById?: Map<string, { id: string; name: string }>;
} = {}) {
  render(
    <ChatMessageRow
      message={message}
      coworkersById={coworkersById}
      coworkersBySlug={new Map()}
      usersById={usersById}
      currentUserId={currentUserId}
      onToggleReaction={canReact ? vi.fn() : undefined}
      onQuote={onQuote}
      onPin={onPin}
      showPinButton={showPinButton}
      onStartEdit={onStartEdit}
      onDelete={onDelete}
      onRemoveUnfurl={onRemoveUnfurl}
      onRetryOutbound={onRetryOutbound}
      onRetryMention={onRetryMention}
      onRemoveOutbound={onRemoveOutbound}
      onJumpToQuotedMessage={onJumpToQuotedMessage}
      onSendToSelf={onSendToSelf}
      onReplyPrivately={onReplyPrivately}
      isSelfDirect={isSelfDirect}
      showOutboundSentTick={showOutboundSentTick}
      isEditing={isEditing}
      editDraft={editDraft}
      onEditDraftChange={onEditDraftChange}
      onCancelEdit={onCancelEdit}
      onSaveEdit={onSaveEdit}
      isSavingEdit={isSavingEdit}
      isSaving={isSaving}
      isContinuation={isContinuation}
      isFirstOfDay={isFirstOfDay}
      isPinned={isPinned}
    />,
  );
}

function renderContinuation(message: ChatRoomMessage = userMessage()) {
  renderRow({ message, isContinuation: true });
}

function hoverPill() {
  return document.querySelector('[data-message-actions="hover"]');
}

function hoverCardTriggers() {
  return document.querySelectorAll('[data-slot="hover-card-trigger"]');
}

describe("ChatMessageRow", () => {
  it("renders a project-picker reply as a compact linked project without the technical ID", () => {
    const projectId = "01a09b66-77dd-740e-889e-d4ed60b6007b";
    renderRow({
      message: userMessage({
        content: `Use project "albina" (project ID: ${projectId}).`,
      }),
    });
    const body = screen.getByTestId("room-message-body");
    expect(within(body).getByRole("link", { name: /albina/ })).toHaveAttribute(
      "href",
      `/projects/${projectId}`,
    );
    expect(within(body).getByTestId("project-avatar")).toBeInTheDocument();
    expect(body).not.toHaveTextContent(projectId);
    expect(body).not.toHaveTextContent("Use project");
  });
  it("skips re-rendering for an identical prop set", () => {
    const message = userMessage();
    const coworkersById = new Map<string, ChatRoomCoworkerParticipant>();
    const coworkersBySlug = new Map<string, ChatRoomCoworkerParticipant>();
    const onToggleReaction = vi.fn();
    const row = () => (
      <ChatMessageRow
        message={message}
        coworkersById={coworkersById}
        coworkersBySlug={coworkersBySlug}
        onToggleReaction={onToggleReaction}
      />
    );
    const { rerender } = render(row());
    const rendersAfterMount = markdownRenders.count;
    expect(rendersAfterMount).toBeGreaterThan(0);

    rerender(row());

    expect(markdownRenders.count).toBe(rendersAfterMount);
  });

  it.each([
    ["Jamal", "Coworker", coworkerMessage],
    ["Joseph", "Soko Bot", sokoBotMessage],
  ])("names %s as a %s before the sender name", (name, kind, message) => {
    renderRow({ message: message() });

    // The glossary: a Soko Bot and a Coworker are neither of them an Agent.
    const sender = screen.getByRole("button", { name: `${name} (${kind})` });
    const icon = sender.querySelector("svg");
    expect(icon).toBeInTheDocument();
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon?.nextElementSibling).toHaveTextContent(name);
    expect(
      screen.queryByTestId("coworker-avatar-badge"),
    ).not.toBeInTheDocument();
  });

  it("drops Core's receipt above a Soko Bot reply its result card shows", () => {
    const card = {
      id: "550e8400-e29b-41d4-a716-446655440010",
      capturedAt: new Date("2026-11-29T09:00:00.000Z"),
    };
    const content =
      "Configured schedule.\n\nDone — I'll remind you every Monday at 9:00.";
    renderRow({
      message: sokoBotMessage({ content, resultPreviews: [card] }),
    });
    expect(screen.queryByText(/Configured schedule\./)).toBeNull();
    expect(screen.getByText(/Done — I'll remind you/)).toBeInTheDocument();
    cleanup();

    renderRow({ message: sokoBotMessage({ content }) });
    expect(screen.getByText(/Configured schedule\./)).toBeInTheDocument();
  });

  it("keeps a receipt no card shows, beside one a card shows", () => {
    renderRow({
      message: sokoBotMessage({
        content: "Sent email.\nConfigured schedule.\n\nDone.",
        resultPreviews: [
          {
            id: "550e8400-e29b-41d4-a716-446655440010",
            capturedAt: new Date("2026-11-29T09:00:00.000Z"),
          },
        ],
      }),
    });
    expect(screen.getByText(/Sent email\./)).toBeInTheDocument();
    expect(screen.queryByText(/Configured schedule\./)).toBeNull();
    expect(screen.getByText(/Done\./)).toBeInTheDocument();
  });

  it("draws a Soko Bot's live avatar without a ring", () => {
    const message = sokoBotMessage();
    if (message.sender.type !== "sokoBot") throw new Error("fixture");
    message.sender.sokoBot = {
      ...message.sender.sokoBot,
      image: "https://blob/avatar.webp",
      avatarCode: "v1.robot.scarlet.white.ink.r.M",
    };
    render(
      <ChatMessageRow
        message={message}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        onToggleReaction={vi.fn()}
        liveFace
      />,
    );

    const avatar = screen.getByTestId("message-sender-avatar");
    expect(avatar.querySelector(".ring-1")).toBeNull();
  });

  it("keeps a human sender's name free of the AI mark", () => {
    renderRow({ message: userMessage() });

    expect(
      screen.queryByRole("button", { name: /\((Coworker|Soko Bot)\)/ }),
    ).not.toBeInTheDocument();
    const sender = screen.getByText("Ada").closest('[role="button"]');
    expect(sender).toHaveAccessibleName("Ada");
    expect(sender?.querySelector("svg")).not.toBeInTheDocument();
  });

  it("keeps sender attribution on continuation rows", () => {
    renderRow({ isContinuation: true });

    expect(screen.getByRole("article", { name: "Ada" })).toBeInTheDocument();
  });

  it("omits wall-clock time on continuation rows (group header time is enough)", () => {
    renderRow({ isContinuation: true });

    expect(screen.queryByRole("time")).not.toBeInTheDocument();
    const rail = screen.getByTestId("message-continuation-rail");
    // Same 2rem rail as size-8 avatar keeps body text aligned.
    expect(rail).toHaveClass("w-8", "min-w-8", "max-w-8");
  });

  it("omits wall-clock in the continuation rail while pending before spinner delay", () => {
    vi.useFakeTimers();
    try {
      const createdAt = new Date();
      renderRow({
        isContinuation: true,
        currentUserId: "user-1",
        message: userMessage({
          id: "pending:turn-1",
          content: "on the train",
          createdAt,
          metadata: {
            client_message_id: "turn-1",
            outbound_delivery_status: "pending",
          },
        }),
      });

      expect(screen.queryByTestId("outbound-delivery-pending")).toBeNull();
      expect(screen.queryByRole("time")).not.toBeInTheDocument();
      expect(
        screen.getByTestId("message-continuation-rail"),
      ).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(OUTBOUND_PENDING_SPINNER_DELAY_MS - 1);
      });
      expect(screen.queryByTestId("outbound-delivery-pending")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows reactor names in reaction tooltip in API order", () => {
    renderContinuation(
      userMessage({
        reactions: [
          {
            emoji: "👍",
            count: 2,
            reactedByCurrentUser: true,
            reactors: [
              { id: "user-1", name: "Ada" },
              { id: "user-2", name: "Bob" },
            ],
          },
        ],
      }),
    );

    expect(screen.getByRole("tooltip")).toHaveTextContent("Ada, Bob");
    // Named by what it shows, so a screen reader hears the count, and
    // pressed because tapping it again takes the reader's reaction back.
    expect(
      screen.getByRole("button", { name: "👍 2", pressed: true }),
    ).toBeInTheDocument();
  });

  it("shows and N more when count exceeds listed reactors", () => {
    renderContinuation(
      userMessage({
        reactions: [
          {
            emoji: "🎉",
            count: 5,
            reactedByCurrentUser: false,
            reactors: [
              { id: "user-1", name: "Ada" },
              { id: "user-2", name: "Bob" },
              { id: "user-3", name: "Carol" },
            ],
          },
        ],
      }),
    );

    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "Ada, Bob, Carol, and 2 more",
    );
  });

  it("keeps continuation rows tight so same-sender bursts stay dense", () => {
    renderRow({ isContinuation: true });

    const article = screen.getByRole("article", { name: "Ada" });
    expect(article).toHaveClass("py-0.5");
    expect(article).not.toHaveClass("py-2.5");
    expect(article).not.toHaveClass("mt-3");
  });

  it("separates author groups with top margin instead of fat vertical padding", () => {
    renderRow({ isContinuation: false });

    const article = screen.getByRole("article");
    expect(article).toHaveClass("mt-2");
    expect(article).toHaveClass("pb-0.5");
    expect(article).not.toHaveClass("py-2.5");
  });

  it("omits top margin for first message of the day after a day separator", () => {
    renderRow({ isContinuation: false, isFirstOfDay: true });

    const article = screen.getByRole("article");
    expect(article).toHaveClass("mt-0");
    expect(article).not.toHaveClass("mt-2");
    expect(article).not.toHaveClass("mt-3");
  });

  it("marks the row as saving only while a change waits for Core", () => {
    renderRow({ isSaving: true });
    expect(screen.getByRole("article")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("article")).toHaveClass("opacity-60");

    cleanup();
    renderRow();
    expect(screen.getByRole("article")).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("article")).not.toHaveClass("opacity-60");
  });

  it("exposes message id for quote jump targets", () => {
    renderRow();

    const article = screen.getByRole("article");
    expect(article).toHaveAttribute("id", "message-message-1");
    expect(article).toHaveAttribute("data-message-id", "message-1");
  });

  it("keeps Quote out of the sheet until message actions open", async () => {
    const user = userEvent.setup();
    const onQuote = vi.fn();
    renderRow({ onQuote });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const openActions = screen.getByRole("button", { name: "Actions.more" });
    expect(openActions).toHaveClass("sr-only");
    await user.click(openActions);

    const sheet = screen.getByRole("dialog");
    expect(
      within(sheet).getByRole("button", { name: "Quote.action" }),
    ).toBeInTheDocument();
  });

  it("shows Quote action in the sheet and calls onQuote", async () => {
    const user = userEvent.setup();
    const onQuote = vi.fn();
    renderRow({ onQuote });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Quote.action",
      }),
    );
    expect(onQuote).toHaveBeenCalledWith(
      expect.objectContaining({ id: "message-1" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows Copy text and Copy link in the message actions sheet", async () => {
    const user = userEvent.setup();
    renderRow({
      message: userMessage({ content: "Selectable chat body" }),
      onQuote: vi.fn(),
    });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));

    const sheet = screen.getByRole("dialog");
    expect(
      within(sheet).getByRole("button", {
        name: "Copy.action",
      }),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByRole("button", {
        name: "Copy.link",
      }),
    ).toBeInTheDocument();
  });

  it("copies stored message content and closes the sheet", async () => {
    copyMock.mockClear();
    const user = userEvent.setup();
    renderRow({
      message: userMessage({ content: "**bold** body" }),
      onQuote: vi.fn(),
    });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Copy.action",
      }),
    );

    expect(copyMock).toHaveBeenCalledWith(
      "**bold** body",
      expect.objectContaining({
        copySuccessMessage: "Copy.success",
        copyErrorMessage: "Copy.error",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("copies a message link from the sheet", async () => {
    copyMock.mockClear();
    const user = userEvent.setup();
    renderRow({
      message: userMessage({ content: "**bold** body" }),
      onQuote: vi.fn(),
    });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Copy.link",
      }),
    );

    expect(copyMock).toHaveBeenCalledWith(
      `${window.location.origin}/chat/rooms/room-1?message=message-1`,
      expect.objectContaining({
        copySuccessMessage: "Copy.linkSuccess",
        copyErrorMessage: "Copy.linkError",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("hides Copy text when the message has no copyable content", async () => {
    const user = userEvent.setup();
    renderRow({
      message: userMessage({ content: "   " }),
      onQuote: vi.fn(),
    });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));

    const sheet = screen.getByRole("dialog");
    expect(
      within(sheet).queryByRole("button", {
        name: "Copy.action",
      }),
    ).not.toBeInTheDocument();
    expect(
      within(sheet).getByRole("button", {
        name: "Copy.link",
      }),
    ).toBeInTheDocument();
  });

  it("hides Copy text and Copy link on a still-streaming overlay message", async () => {
    const user = userEvent.setup();
    renderRow({
      message: coworkerMessage({
        id: "stream:turn-1",
        content: "partial answer",
      }),
      onQuote: vi.fn(),
    });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));

    const sheet = screen.getByRole("dialog");
    expect(
      within(sheet).queryByRole("button", {
        name: "Copy.action",
      }),
    ).not.toBeInTheDocument();
    expect(
      within(sheet).queryByRole("button", {
        name: "Copy.link",
      }),
    ).not.toBeInTheDocument();
  });

  it("offers no reactions where the reader cannot react", async () => {
    const user = userEvent.setup();
    renderRow({
      canReact: false,
      message: userMessage({
        reactions: [
          {
            emoji: "👍",
            count: 1,
            reactedByCurrentUser: false,
            reactors: [{ id: "user-1", name: "Ada" }],
          },
        ],
      }),
    });

    // The existing Reaction still says who reacted, but cannot be toggled.
    expect(
      screen.getByRole("button", { name: "👍 1", pressed: false }),
    ).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    const sheet = screen.getByRole("dialog");
    expect(
      within(sheet).queryByRole("button", { name: "Reactions.toggle" }),
    ).not.toBeInTheDocument();
    expect(
      within(sheet).queryByRole("button", { name: "Reactions.add" }),
    ).not.toBeInTheDocument();
  });

  it("offers no reactions on the hover pill where the reader cannot react", async () => {
    const user = userEvent.setup();
    renderRow({ canReact: false, message: userMessage({ content: "Hi" }) });
    await user.hover(screen.getByRole("article"));

    const hoverActions = document.querySelector(
      '[data-message-actions="hover"]',
    ) as HTMLElement;
    expect(hoverActions).toBeTruthy();
    expect(
      within(hoverActions).queryByRole("button", { name: "Reactions.toggle" }),
    ).not.toBeInTheDocument();
    expect(
      within(hoverActions).queryByRole("button", { name: "Reactions.add" }),
    ).not.toBeInTheDocument();
  });

  it("sends a message to yourself from the sheet", async () => {
    const user = userEvent.setup();
    const onSendToSelf = vi.fn();
    const message = userMessage({ content: "Keep this" });
    renderRow({ message, onSendToSelf });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Copy.sendToSelf",
      }),
    );

    expect(onSendToSelf).toHaveBeenCalledExactlyOnceWith(message);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("saves a message for later from the sheet and offers the Saved list", async () => {
    const user = userEvent.setup();
    saveActionMock.mockResolvedValue({ ok: true, value: null });
    renderRow({ message: userMessage({ content: "Ship Friday" }) });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "SavedMessages.save",
      }),
    );

    await waitFor(() => {
      expect(saveActionMock).toHaveBeenCalledExactlyOnceWith("message-1");
    });
    expect(toastMock.success).toHaveBeenCalledWith(
      "SavedMessages.saved",
      expect.objectContaining({
        action: expect.objectContaining({ label: "SavedMessages.view" }),
      }),
    );
    toastMock.success.mock.calls[0][1].action.onClick();
    expect(routerPushMock).toHaveBeenCalledWith("/chat/catch-up/saved");
  });

  it("shows the save error when saving fails", async () => {
    const user = userEvent.setup();
    saveActionMock.mockResolvedValue({
      ok: false,
      error: { message: "Could not save the message." },
    });
    renderRow({ message: userMessage() });
    await user.hover(screen.getByRole("article"));

    await user.click(
      within(hoverPill() as HTMLElement).getByRole("button", {
        name: "Actions.overflow",
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "SavedMessages.save" }),
    );

    await waitFor(() => {
      expect(toastMock.error).toHaveBeenCalledWith(
        "Could not save the message.",
      );
    });
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("replies privately to another member's message from the hover overflow", async () => {
    const user = userEvent.setup();
    const onReplyPrivately = vi.fn();
    const message = userMessage({ content: "Can we talk?" });
    renderRow({ message, currentUserId: "user-2", onReplyPrivately });
    await user.hover(screen.getByRole("article"));

    await user.click(
      within(hoverPill() as HTMLElement).getByRole("button", {
        name: "Actions.overflow",
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "ReplyPrivately.action" }),
    );

    expect(onReplyPrivately).toHaveBeenCalledExactlyOnceWith(message);
  });

  it("replies privately from the sheet", async () => {
    const user = userEvent.setup();
    const onReplyPrivately = vi.fn();
    const message = userMessage({ content: "Can we talk?" });
    renderRow({ message, currentUserId: "user-2", onReplyPrivately });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "ReplyPrivately.action",
      }),
    );

    expect(onReplyPrivately).toHaveBeenCalledExactlyOnceWith(message);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each([
    ["your own message", userMessage(), "user-1"],
    ["a Coworker's message", coworkerMessage(), "user-2"],
    ["a Soko Bot's message", sokoBotMessage(), "user-2"],
  ])(
    "offers no private reply to %s",
    async (_label, message, currentUserId) => {
      const user = userEvent.setup();
      renderRow({ message, currentUserId, onReplyPrivately: vi.fn() });

      await user.click(screen.getByRole("button", { name: "Actions.more" }));

      expect(
        within(screen.getByRole("dialog")).queryByRole("button", {
          name: "ReplyPrivately.action",
        }),
      ).not.toBeInTheDocument();
    },
  );

  it("sends a message to yourself from the hover overflow", async () => {
    const user = userEvent.setup();
    const onSendToSelf = vi.fn();
    const message = userMessage({ content: "Keep this too" });
    renderRow({ message, onSendToSelf });
    await user.hover(screen.getByRole("article"));

    await user.click(
      within(hoverPill() as HTMLElement).getByRole("button", {
        name: "Actions.overflow",
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Copy.sendToSelf" }),
    );

    expect(onSendToSelf).toHaveBeenCalledExactlyOnceWith(message);
  });

  it("hides Send to yourself without a handler and on a streaming overlay", async () => {
    const user = userEvent.setup();
    renderRow({ message: userMessage({ content: "In my Self Direct" }) });
    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    expect(
      within(screen.getByRole("dialog")).queryByRole("button", {
        name: "Copy.sendToSelf",
      }),
    ).not.toBeInTheDocument();
    cleanup();

    renderRow({
      message: coworkerMessage({
        id: "stream:turn-1",
        content: "Still streaming",
      }),
      onSendToSelf: vi.fn(),
    });
    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    expect(
      within(screen.getByRole("dialog")).queryByRole("button", {
        name: "Copy.sendToSelf",
      }),
    ).not.toBeInTheDocument();
  });

  it("shows Pin message on the hover action pill", async () => {
    const user = userEvent.setup();
    const onPin = vi.fn();
    renderRow({
      message: userMessage({ content: "Pin me" }),
      onPin,
      showPinButton: true,
    });
    await user.hover(screen.getByRole("article"));

    const hoverActions = document.querySelector(
      '[data-message-actions="hover"]',
    );
    expect(hoverActions).toBeTruthy();
    await user.click(
      within(hoverActions as HTMLElement).getByRole("button", {
        name: "Actions.overflow",
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", {
        name: "PinnedMessages.pin",
      }),
    );
    expect(onPin).toHaveBeenCalledTimes(1);
  });

  it("shows Copy link on hover overflow when the body is empty", async () => {
    const user = userEvent.setup();
    renderRow({
      message: userMessage({ content: "   " }),
      onQuote: vi.fn(),
    });
    await user.hover(screen.getByRole("article"));

    const hoverActions = document.querySelector(
      '[data-message-actions="hover"]',
    );
    expect(hoverActions).toBeTruthy();
    await user.click(
      within(hoverActions as HTMLElement).getByRole("button", {
        name: "Actions.overflow",
      }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Copy.action" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("menuitem", { name: "Copy.link" }),
    ).toBeInTheDocument();
  });

  it("copies a message link from the hover overflow and hides Copy text", async () => {
    const user = userEvent.setup();
    copyMock.mockClear();
    renderRow({
      message: userMessage({ content: "Hover copy body" }),
      onQuote: vi.fn(),
    });
    await user.hover(screen.getByRole("article"));

    const hoverActions = document.querySelector(
      '[data-message-actions="hover"]',
    );
    expect(hoverActions).toBeTruthy();
    await user.click(
      within(hoverActions as HTMLElement).getByRole("button", {
        name: "Actions.overflow",
      }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Copy.action" }),
    ).not.toBeInTheDocument();
    await user.click(
      await screen.findByRole("menuitem", { name: "Copy.link" }),
    );
    expect(copyMock).toHaveBeenCalledWith(
      `${window.location.origin}/chat/rooms/room-1?message=message-1`,
      expect.objectContaining({
        copySuccessMessage: "Copy.linkSuccess",
        copyErrorMessage: "Copy.linkError",
      }),
    );
  });

  it("hides Copy when the message is deleted", async () => {
    const user = userEvent.setup();
    renderRow({
      currentUserId: "user-1",
      onDelete: vi.fn(),
      onQuote: vi.fn(),
      message: userMessage({
        content: "gone",
        deletedAt: new Date("2026-07-02T10:00:00.000Z"),
      }),
    });
    await user.hover(screen.getByRole("article"));

    expect(
      screen.queryByRole("button", { name: "Copy.action" }),
    ).not.toBeInTheDocument();
    expect(
      document.querySelector('[data-message-actions="hover"]'),
    ).not.toBeInTheDocument();
  });

  it("hides Copy while a coworker message is still thinking", async () => {
    const user = userEvent.setup();
    renderRow({
      message: coworkerMessage({
        id: "stream:asst-1",
        content: "",
        metadata: { streaming: true },
      }),
      onQuote: vi.fn(),
    });
    await user.hover(screen.getByRole("article"));

    expect(
      screen.queryByRole("button", { name: "Copy.action" }),
    ).not.toBeInTheDocument();
    expect(
      document.querySelector('[data-message-actions="hover"]'),
    ).not.toBeInTheDocument();
  });

  it("dismisses the sheet when swiped down past the threshold", async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderRow({ onQuote: vi.fn() });
      await user.click(screen.getByRole("button", { name: "Actions.more" }));

      const sheet = screen.getByRole("dialog");
      const handle = sheet.querySelector("[data-sheet-swipe-handle]");
      expect(handle).toBeTruthy();

      await act(async () => {
        handle!.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            pointerId: 1,
            clientX: 40,
            clientY: 20,
          }),
        );
        sheet.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            pointerId: 1,
            clientX: 40,
            clientY: 140,
          }),
        );
        sheet.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            pointerId: 1,
            clientX: 40,
            clientY: 140,
          }),
        );
        await vi.advanceTimersByTimeAsync(200);
      });

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens message actions sheet after long-press when hover is unavailable", async () => {
    const matchMediaSpy = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));

    try {
      vi.useFakeTimers();
      renderRow({ onQuote: vi.fn() });
      const article = screen.getByRole("article");

      await act(async () => {
        article.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            clientX: 10,
            clientY: 10,
          }),
        );
        await vi.advanceTimersByTimeAsync(500);
      });

      expect(screen.getByRole("dialog")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      matchMediaSpy.mockRestore();
    }
  });

  it("shows who reacted in the message actions sheet when hover is unavailable", async () => {
    const matchMediaSpy = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));

    try {
      vi.useFakeTimers();
      renderRow({
        onQuote: vi.fn(),
        message: userMessage({
          reactions: [
            {
              emoji: "👍",
              count: 2,
              reactedByCurrentUser: true,
              reactors: [
                { id: "user-1", name: "Ada" },
                { id: "user-2", name: "Bob" },
              ],
            },
          ],
        }),
      });
      const article = screen.getByRole("article");

      await act(async () => {
        article.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            clientX: 10,
            clientY: 10,
          }),
        );
        await vi.advanceTimersByTimeAsync(500);
      });

      const dialog = screen.getByRole("dialog");
      expect(
        within(dialog).getByRole("list", { name: "Reactions.whoReactedList" }),
      ).toBeInTheDocument();
      expect(within(dialog).getByText("Ada, Bob")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      matchMediaSpy.mockRestore();
    }
  });

  it("clears native text selection when long-press opens message actions", async () => {
    const matchMediaSpy = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));

    try {
      vi.useFakeTimers();
      renderRow({
        message: userMessage({ content: "Selectable chat body" }),
        onQuote: vi.fn(),
      });
      const article = screen.getByRole("article");

      const range = document.createRange();
      range.selectNodeContents(article);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      expect(selection?.rangeCount).toBeGreaterThan(0);

      await act(async () => {
        article.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            clientX: 10,
            clientY: 10,
          }),
        );
        await vi.advanceTimersByTimeAsync(500);
      });

      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(window.getSelection()?.rangeCount ?? 0).toBe(0);
      expect(article.className).toContain("[@media(hover:none)]:select-none");
      expect(article.className).toContain(
        "[@media(hover:none)]:[-webkit-touch-callout:none]",
      );
    } finally {
      vi.useRealTimers();
      matchMediaSpy.mockRestore();
    }
  });

  /**
   * The text runs the full width and the opaque pill draws over it, as
   * Slack's does. The row used to give up 16rem forever so that one hovered
   * row had somewhere to put eight buttons.
   */
  it("reserves no gutter for the hover pill", () => {
    renderRow();

    const tokens = screen.getByRole("article").className.split(/\s+/);
    expect(tokens).not.toContain("[@media(hover:hover)]:pr-64");
    expect(tokens).not.toContain("[@media(hover:hover)]:pr-72");
    expect(tokens).toContain("px-2");
  });

  it("gives the hover pill the pointer only while it shows", async () => {
    const user = userEvent.setup();
    renderRow();
    await user.hover(screen.getByRole("article"));

    // The pill hangs over the row above, so a hidden one must not take that
    // row's pointer. Hit testing across rows needs real CSS, so this locks
    // the class combination; the behaviour itself was checked in a browser.
    const pillClasses = hoverPill()?.className.split(/\s+/);
    expect(pillClasses).toContain("[@media(hover:hover)]:pointer-events-none");
    expect(pillClasses).toContain(
      "[@media(hover:hover)]:group-hover:pointer-events-auto",
    );
    expect(pillClasses).toContain("focus-within:pointer-events-auto");
  });

  /**
   * A row with a name-and-time header has an empty right half on that line
   * for the pill to park in, hiding nothing. A continuation has no header, so
   * it lifts clear onto the line above instead of covering its own first one.
   */
  it("parks the hover pill on the header line", async () => {
    const user = userEvent.setup();
    renderRow();
    await user.hover(screen.getByRole("article"));

    expect(hoverPill()?.className.split(/\s+/)).toContain("-translate-y-1/4");
  });

  it("lifts the hover pill clear of a row that has no header", async () => {
    const user = userEvent.setup();
    renderRow({ isContinuation: true });
    await user.hover(screen.getByRole("article"));

    expect(hoverPill()?.className.split(/\s+/)).toContain("-translate-y-3/4");
  });

  it("lifts the hover pill clear of a header that carries tags", async () => {
    const user = userEvent.setup();
    renderRow({
      message: userMessage({
        signal: {
          tags: ["decisionMade"],
          probabilities: {},
          addressedUserIds: [],
          commitmentDueAt: null,
          loopClosedAt: null,
          loopTaskId: null,
          correctedTags: [],
        },
      }),
    });
    await user.hover(screen.getByRole("article"));

    expect(hoverPill()?.className.split(/\s+/)).toContain("-translate-y-full");
  });

  it("keeps the hover pill inert while its More menu is open", async () => {
    const user = userEvent.setup();
    renderRow();
    await user.hover(screen.getByRole("article"));
    const pill = hoverPill() as HTMLElement;
    await user.click(
      within(pill).getByRole("button", { name: "Actions.overflow" }),
    );
    await screen.findByRole("menuitem", { name: "Copy.link" });

    const pillClasses = pill.className.split(/\s+/);
    expect(pillClasses).toContain("[@media(hover:hover)]:pointer-events-none");
    expect(pillClasses).not.toContain(
      "[@media(hover:hover)]:group-hover:pointer-events-auto",
    );
    expect(pillClasses).not.toContain("focus-within:pointer-events-auto");
  });

  it("renders quote snapshot from DTO and hands a jump to the transcript", async () => {
    const user = userEvent.setup();
    const onJumpToQuotedMessage = vi.fn();

    renderRow({
      message: userMessage({
        content: "Reply body",
        quote: {
          messageId: "quoted-original",
          authorName: "Bob",
          snippet: "Earlier thought",
        },
      }),
      onJumpToQuotedMessage,
    });

    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("Earlier thought")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Jump to message from Bob" }),
    );
    // The row does not know which rows the transcript has mounted, so the
    // transcript owns the scroll.
    expect(onJumpToQuotedMessage).toHaveBeenCalledExactlyOnceWith(
      "quoted-original",
    );
  });

  it("opens the Message link for a quote from another room without an empty body", async () => {
    const user = userEvent.setup();
    const onJumpToQuotedMessage = vi.fn();
    renderRow({
      message: userMessage({
        content: "",
        quote: {
          messageId: "source-message",
          roomId: "source-room",
          authorName: "Bob",
          snippet: "Saved for later",
        },
      }),
      onJumpToQuotedMessage,
    });

    expect(screen.queryByTestId("room-message-body")).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Jump to message from Bob" }),
    );
    expect(routerPushMock).toHaveBeenCalledExactlyOnceWith(
      "/chat/rooms/source-room?message=source-message",
    );
    expect(onJumpToQuotedMessage).not.toHaveBeenCalled();
  });

  it("shows quote image attachment as inert thumbnail, not a link", () => {
    renderRow({
      message: userMessage({
        content: "Reply body",
        quote: {
          messageId: "original-image",
          authorName: "Bob",
          snippet: "check this shot",
          attachments: [
            {
              fileName: "launch.png",
              url: "https://blob.example/launch.png",
              mediaKind: "image",
            },
          ],
        },
      }),
    });

    const jumpButton = screen.getByRole("button", {
      name: "Jump to message from Bob",
    });
    const thumb = jumpButton.querySelector(
      'img[src="https://blob.example/launch.png"]',
    );
    expect(thumb).toBeInTheDocument();
    expect(thumb).toHaveAttribute("alt", "");
    expect(
      screen.queryByRole("link", { name: /launch\.png/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("check this shot")).toBeInTheDocument();
  });

  it("shows a thumbnail for every image of a quoted message", () => {
    renderRow({
      message: userMessage({
        content: "Reply body",
        quote: {
          messageId: "original-images",
          authorName: "Bob",
          snippet: "all the ways",
          attachments: ["a", "b", "c", "d"].map((name) => ({
            fileName: `${name}.png`,
            url: `https://blob.example/${name}.png`,
            mediaKind: "image" as const,
          })),
        },
      }),
    });

    const jumpButton = screen.getByRole("button", {
      name: "Jump to message from Bob",
    });
    expect(
      [...jumpButton.querySelectorAll("img")].map((img) =>
        img.getAttribute("src"),
      ),
    ).toEqual([
      "https://blob.example/a.png",
      "https://blob.example/b.png",
      "https://blob.example/c.png",
      "https://blob.example/d.png",
    ]);
  });

  it("shows quote file attachment as inert icon thumb, not a link", () => {
    renderRow({
      message: userMessage({
        content: "Reply body",
        quote: {
          messageId: "original-file",
          authorName: "Bob",
          snippet: "see the brief",
          attachments: [
            {
              fileName: "brief.pdf",
              url: "https://blob.example/brief.pdf",
              mediaKind: "file",
            },
          ],
        },
      }),
    });

    const jumpButton = screen.getByRole("button", {
      name: "Jump to message from Bob",
    });
    expect(
      screen.queryByRole("link", { name: /brief\.pdf/i }),
    ).not.toBeInTheDocument();
    expect(jumpButton.querySelector("svg")).not.toBeNull();
    expect(screen.queryByText("brief.pdf")).not.toBeInTheDocument();
  });

  it("jumps to original message when quote attachment thumb is clicked", async () => {
    const user = userEvent.setup();
    const onJumpToQuotedMessage = vi.fn();

    renderRow({
      message: userMessage({
        content: "Reply body",
        quote: {
          messageId: "original-with-thumb",
          authorName: "Bob",
          snippet: "check this shot",
          attachments: [
            {
              fileName: "launch.png",
              url: "https://blob.example/launch.png",
              mediaKind: "image",
            },
          ],
        },
      }),
      onJumpToQuotedMessage,
    });

    const jumpButton = screen.getByRole("button", {
      name: "Jump to message from Bob",
    });
    const thumb = jumpButton.querySelector(
      'img[src="https://blob.example/launch.png"]',
    );
    expect(thumb).toBeTruthy();
    await user.click(thumb!);
    expect(onJumpToQuotedMessage).toHaveBeenCalledExactlyOnceWith(
      "original-with-thumb",
    );
  });

  it("keeps legacy quotes without attachment text-only", () => {
    renderRow({
      message: userMessage({
        content: "Reply body",
        quote: {
          messageId: "legacy-quote",
          authorName: "Bob",
          snippet: "old text-only quote",
        },
      }),
    });

    expect(screen.getByText("old text-only quote")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("wraps consecutive file attachments in one horizontal row", () => {
    renderRow({
      message: userMessage({
        content:
          "[a.png](https://cdn.example/a.png)\n[b.png](https://cdn.example/b.png)\n",
      }),
    });

    const rows = screen.getAllByTestId("room-message-attachment-row");
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getAllByTestId("chip")).toHaveLength(2);
  });

  it("renders a sent sticker for another participant without the sender's collection", () => {
    const url =
      "https://test.public.blob.vercel-storage.com/stickers/alice/id/wave.png";
    renderRow({
      currentUserId: "recipient-user",
      message: userMessage({ content: `[wave.png](${url})\n` }),
    });
    const image = screen.getByRole("img", { name: "wave.png" });
    expect(image).toHaveAttribute("src", url);
    expect(image).toHaveAttribute("width", "160");
    expect(screen.queryByTestId("chip")).not.toBeInTheDocument();
  });

  it("uses large variant for a single image attachment", () => {
    renderRow({
      message: userMessage({
        content: "[photo.png](https://cdn.example/photo.png)\n",
      }),
    });

    const chip = screen.getByTestId("chip");
    expect(chip).toHaveAttribute("data-variant", "large");
    expect(chip).toHaveAttribute("data-size-class", "");
  });

  it("keeps thumb size-16 for multiple consecutive image attachments", () => {
    renderRow({
      message: userMessage({
        content:
          "[a.png](https://cdn.example/a.png)\n[b.png](https://cdn.example/b.png)\n",
      }),
    });

    const chips = within(
      screen.getByTestId("room-message-attachment-row"),
    ).getAllByTestId("chip");
    expect(chips).toHaveLength(2);
    for (const chip of chips) {
      expect(chip).toHaveAttribute("data-variant", "thumb");
      expect(chip).toHaveAttribute("data-size-class", "size-16");
    }
  });

  it("keeps thumb size-16 for a single non-image attachment", () => {
    renderRow({
      message: userMessage({
        content: "[notes.pdf](https://cdn.example/notes.pdf)\n",
      }),
    });

    const chip = screen.getByTestId("chip");
    expect(chip).toHaveAttribute("data-variant", "thumb");
    expect(chip).toHaveAttribute("data-size-class", "size-16");
  });

  describe("message image gallery", () => {
    function openedImageName(): string | null {
      return (
        screen
          .getByTestId("image-viewer-stage")
          .querySelector("img[data-zoom]")
          ?.getAttribute("alt") ?? null
      );
    }

    it("steps through the message's images across rows, skipping other files", async () => {
      const user = userEvent.setup();
      renderRow({
        message: userMessage({
          content: [
            "Three photos from yesterday",
            "[stage.jpg](https://cdn.example/stage.jpg) [panel.jpg](https://cdn.example/panel.jpg) [agenda.pdf](https://cdn.example/agenda.pdf)",
            "",
            "And the room:",
            "[crowd.jpg](https://cdn.example/crowd.jpg)",
          ].join("\n"),
        }),
      });

      await user.click(screen.getByRole("button", { name: "panel.jpg" }));

      expect(openedImageName()).toBe("panel.jpg");
      expect(screen.getByTestId("image-viewer-toolbar")).toHaveTextContent(
        "2 / 3",
      );

      await user.keyboard("{ArrowRight}");
      expect(openedImageName()).toBe("crowd.jpg");
    });

    it("closes when an edit removes the open image and stays closed when it returns", async () => {
      const user = userEvent.setup();
      const withImages = userMessage({
        content:
          "[stage.jpg](https://cdn.example/stage.jpg) [panel.jpg](https://cdn.example/panel.jpg)",
      });
      const row = (message: ChatRoomMessage) => (
        <ChatMessageRow
          message={message}
          coworkersById={new Map()}
          coworkersBySlug={new Map()}
          onToggleReaction={vi.fn()}
        />
      );
      const { rerender } = render(row(withImages));

      await user.click(screen.getByRole("button", { name: "panel.jpg" }));
      expect(openedImageName()).toBe("panel.jpg");

      rerender(
        row({
          ...withImages,
          content: "[stage.jpg](https://cdn.example/stage.jpg)",
        }),
      );
      expect(screen.queryByTestId("image-viewer")).not.toBeInTheDocument();

      rerender(row(withImages));
      expect(screen.queryByTestId("image-viewer")).not.toBeInTheDocument();
    });

    it("counts an image linked twice once", async () => {
      const user = userEvent.setup();
      renderRow({
        message: userMessage({
          content: [
            "[stage.jpg](https://cdn.example/stage.jpg) [panel.jpg](https://cdn.example/panel.jpg)",
            "",
            "again:",
            "[stage.jpg](https://cdn.example/stage.jpg)",
          ].join("\n"),
        }),
      });

      await user.click(screen.getAllByRole("button", { name: "stage.jpg" })[1]);

      expect(screen.getByTestId("image-viewer-toolbar")).toHaveTextContent(
        "1 / 2",
      );
    });
  });

  it("collapses long text with a large solo image behind Show more", () => {
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(900);
    const client = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(384);
    try {
      renderRow({
        message: userMessage({
          content: `${Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n\n")}\n\n[chart.png](https://cdn.example/chart.png)\n`,
        }),
      });

      const body = screen.getByTestId("room-message-body");
      expect(body.className).toContain("max-h-96");
      expect(
        screen.getByRole("button", { name: "Show more" }),
      ).toBeInTheDocument();
    } finally {
      scroll.mockRestore();
      client.mockRestore();
    }
  });

  it("linkifies membership-visible channel names in the body", () => {
    render(
      <ChatMessageRow
        message={userMessage({ content: "see #general please" })}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        channelLinks={[
          {
            name: "general",
            slug: "general",
            href: "/chat/rooms/room-general",
          },
        ]}
        onToggleReaction={vi.fn()}
      />,
    );

    const body = screen.getByTestId("room-message-body");
    expect(body.textContent).toContain("[#general](/chat/rooms/room-general)");
  });

  it("styles @all mention tokens in quote snippets", () => {
    renderRow({
      message: userMessage({
        content: "Reply body",
        quote: {
          messageId: "original-1",
          authorName: "Bob",
          snippet: "please add @all:all tagging",
        },
      }),
    });

    const quoteButton = screen.getByRole("button", {
      name: "Jump to message from Bob",
    });
    // Markdown mock renders children as text, so the mention HTML string is visible.
    const formatted = quoteButton.textContent ?? "";
    expect(formatted).toContain("text-foreground");
    expect(formatted).toContain(">@Everyone</span>");
    expect(formatted).not.toContain("@all");
  });

  it("preserves newlines in multi-line quote snippets", () => {
    renderRow({
      message: userMessage({
        content: "Reply body",
        quote: {
          messageId: "original-2",
          authorName: "Bob",
          snippet: "line one\nline two",
        },
      }),
    });

    const quoteButton = screen.getByRole("button", {
      name: "Jump to message from Bob",
    });
    expect(quoteButton.textContent).toContain("line one\nline two");
  });

  it("clamps long quotes and expands with More/Less when content overflows", async () => {
    const user = userEvent.setup();
    const scrollDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    const clientDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return 120;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return 40;
      },
    });

    try {
      const fullSnippet =
        "Two more things about the chat here:\nCan you please make chat drafts persistent during tab-switches. Writing a long message and losing it because I quickly wanted to check sth. in another chat is painful :) and please add @all:all tagging functionality please.";

      renderRow({
        message: userMessage({
          content: "Reply body",
          quote: {
            messageId: "original-3",
            authorName: "Phil",
            snippet: fullSnippet,
          },
        }),
      });

      const jumpButton = screen.getByRole("button", {
        name: "Jump to message from Phil",
      });
      expect(jumpButton.querySelector(".line-clamp-4")).not.toBeNull();

      await user.click(screen.getByRole("button", { name: "More" }));
      expect(jumpButton.querySelector(".line-clamp-4")).toBeNull();
      expect(screen.getByRole("button", { name: "Less" })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Less" }));
      expect(jumpButton.querySelector(".line-clamp-4")).not.toBeNull();
      expect(screen.getByRole("button", { name: "More" })).toBeInTheDocument();
    } finally {
      if (scrollDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollHeight",
          scrollDescriptor,
        );
      }
      if (clientDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientHeight",
          clientDescriptor,
        );
      }
    }
  });

  it("hides More when the clamped quote does not overflow", () => {
    const scrollDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    const clientDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return 20;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return 20;
      },
    });

    try {
      renderRow({
        message: userMessage({
          content: "Reply body",
          quote: {
            messageId: "original-short",
            authorName: "Phil",
            snippet: "short quote",
          },
        }),
      });

      expect(
        screen.queryByRole("button", { name: "More" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Jump to message from Phil" }),
      ).toBeInTheDocument();
    } finally {
      if (scrollDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollHeight",
          scrollDescriptor,
        );
      }
      if (clientDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientHeight",
          clientDescriptor,
        );
      }
    }
  });

  it("clamps long message bodies and expands with Show more/Show less", async () => {
    const user = userEvent.setup();
    const scrollDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    const clientDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return 400;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return 80;
      },
    });

    try {
      const longBody = Array.from(
        { length: 20 },
        (_, i) => `Line ${i + 1} of a very long chat message.`,
      ).join("\n");

      renderRow({
        message: userMessage({ content: longBody }),
      });

      const body = screen.getByTestId("room-message-body");
      expect(body.className).toContain("max-h-96");
      expect(
        screen.getByRole("button", { name: "Show more" }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Show more" }));
      expect(body.className).not.toContain("max-h-96");
      expect(
        screen.getByRole("button", { name: "Show less" }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Show less" }));
      expect(body.className).toContain("max-h-96");
      expect(
        screen.getByRole("button", { name: "Show more" }),
      ).toBeInTheDocument();
    } finally {
      if (scrollDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollHeight",
          scrollDescriptor,
        );
      }
      if (clientDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientHeight",
          clientDescriptor,
        );
      }
    }
  });

  it("renders emoji-only messages as jumbo", () => {
    renderRow({
      message: userMessage({ content: "👍" }),
    });

    const body = screen.getByTestId("room-message-body");
    expect(body).toHaveAttribute("data-jumbo-emoji", "1");
    expect(body.className).toContain("text-4xl");
    expect(body.className).not.toContain("max-h-96");
  });

  it("keeps mixed text+emoji at normal size", () => {
    renderRow({
      message: userMessage({ content: "foobar 👍" }),
    });

    const body = screen.getByTestId("room-message-body");
    expect(body).not.toHaveAttribute("data-jumbo-emoji");
    expect(body.className).not.toContain("text-4xl");
  });

  it("hides Show more when the message body does not overflow", () => {
    const scrollDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );
    const clientDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return 40;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return 40;
      },
    });

    try {
      renderRow({
        message: userMessage({ content: "Short message" }),
      });

      expect(screen.getByTestId("room-message-body").className).toContain(
        "max-h-96",
      );
      expect(
        screen.queryByRole("button", { name: "Show more" }),
      ).not.toBeInTheDocument();
    } finally {
      if (scrollDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollHeight",
          scrollDescriptor,
        );
      }
      if (clientDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientHeight",
          clientDescriptor,
        );
      }
    }
  });

  it("shows Edit for own user messages and hides for others", async () => {
    const user = userEvent.setup();
    const onStartEdit = vi.fn();

    const { rerender } = render(
      <ChatMessageRow
        message={userMessage()}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        currentUserId="user-1"
        onToggleReaction={vi.fn()}
        onStartEdit={onStartEdit}
      />,
    );
    await user.hover(screen.getByRole("article"));

    expect(
      screen.getByRole("button", { name: "Edit.action" }),
    ).toBeInTheDocument();

    rerender(
      <ChatMessageRow
        message={userMessage()}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        currentUserId="other-user"
        onToggleReaction={vi.fn()}
        onStartEdit={onStartEdit}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Edit.action" }),
    ).not.toBeInTheDocument();

    rerender(
      <ChatMessageRow
        message={coworkerMessage()}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        currentUserId="user-1"
        onToggleReaction={vi.fn()}
        onStartEdit={onStartEdit}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Edit.action" }),
    ).not.toBeInTheDocument();

    rerender(
      <ChatMessageRow
        message={userMessage({ id: "stream:temp" })}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        currentUserId="user-1"
        onToggleReaction={vi.fn()}
        onStartEdit={onStartEdit}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Edit.action" }),
    ).not.toBeInTheDocument();

    rerender(
      <ChatMessageRow
        message={userMessage()}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        currentUserId="user-1"
        onToggleReaction={vi.fn()}
        onStartEdit={onStartEdit}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Edit.action" }));
    expect(onStartEdit).toHaveBeenCalledWith(
      expect.objectContaining({ id: "message-1" }),
    );
  });

  it("puts the edited cue next to the timestamp with a hover time", () => {
    renderRow({
      message: userMessage({
        editedAt: new Date("2026-07-01T15:00:00.000Z"),
      }),
    });

    const label = screen.getByText("Edit.edited");
    expect(label.parentElement).toHaveAttribute(
      "title",
      expect.stringMatching(/^Edited /),
    );
    expect(label.parentElement).not.toHaveAttribute("aria-label");
    expect(screen.getByText(/^Edited /)).toHaveClass("sr-only");
    expect(screen.getByRole("time").parentElement).toContainElement(label);
  });

  it("puts the pinned note next to the timestamp on a pinned message", () => {
    renderRow({ isPinned: true });

    const label = screen.getByText("PinnedMessages.pinned");
    expect(screen.getByRole("time").parentElement).toContainElement(label);
    expect(label.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("puts the pinned note above the body on a pinned continuation", () => {
    renderRow({
      isContinuation: true,
      isPinned: true,
      message: userMessage({ content: "Follow-up" }),
    });

    const label = screen.getByText("PinnedMessages.pinned");
    const body = screen.getByText("Follow-up");
    expect(
      label.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows the pinned note and the edited cue together", () => {
    renderRow({
      isPinned: true,
      message: userMessage({ editedAt: new Date("2026-07-01T15:00:00.000Z") }),
    });

    const header = screen.getByRole("time").parentElement;
    expect(header).toContainElement(screen.getByText("Edit.edited"));
    expect(header).toContainElement(screen.getByText("PinnedMessages.pinned"));
  });

  it("shows no pinned note on a deleted message", () => {
    renderRow({
      isPinned: true,
      message: userMessage({ deletedAt: new Date("2026-07-01T15:00:00.000Z") }),
    });

    expect(screen.getByText("Message.deleted")).toBeInTheDocument();
    expect(screen.queryByText("PinnedMessages.pinned")).not.toBeInTheDocument();
  });

  it("shows no pinned note on an unpinned message", () => {
    renderRow({ isPinned: false });

    expect(screen.queryByText("PinnedMessages.pinned")).not.toBeInTheDocument();
  });

  it("appends the edited cue after continuation body text, not above a quote", () => {
    renderRow({
      isContinuation: true,
      message: userMessage({
        content: "Follow-up",
        editedAt: new Date("2026-07-01T15:00:00.000Z"),
        quote: {
          messageId: "original",
          authorName: "Bob",
          snippet: "quoted line",
        },
      }),
    });

    const label = screen.getByText("Edit.edited");
    const body = screen.getByText("Follow-up");
    const quote = screen.getByRole("button", {
      name: "Jump to message from Bob",
    });
    expect(label.parentElement).toHaveAttribute(
      "title",
      expect.stringMatching(/^Edited /),
    );
    expect(screen.getByText(/^Edited /)).toHaveClass("sr-only");
    expect(
      screen.getByTestId("message-continuation-rail"),
    ).not.toContainElement(label);
    expect(quote).not.toContainElement(label);
    expect(
      body.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      quote.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows enabled Save and Cancel controls while editing a changed draft", () => {
    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original fixed",
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit: vi.fn(),
    });

    const editor = screen.getByRole("textbox");
    expect(editor).toHaveTextContent("Original fixed");
    expect(screen.queryByText("Original")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit.save" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Edit.cancel" })).toBeEnabled();
  });

  it("saves through the Save control and cancels through the Cancel control", async () => {
    const user = userEvent.setup();
    const onSaveEdit = vi.fn();
    const onCancelEdit = vi.fn();

    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original fixed",
      onEditDraftChange: vi.fn(),
      onCancelEdit,
      onSaveEdit,
    });

    await user.click(screen.getByRole("button", { name: "Edit.save" }));
    expect(onSaveEdit).toHaveBeenCalledTimes(1);
    expect(onSaveEdit).toHaveBeenCalledWith("Original fixed");
    expect(onCancelEdit).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Edit.cancel" }));
    expect(onCancelEdit).toHaveBeenCalledTimes(1);
  });

  it("keeps the Save control disabled while the draft is unchanged", () => {
    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original",
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit: vi.fn(),
    });

    expect(screen.getByRole("button", { name: "Edit.save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit.cancel" })).toBeEnabled();
  });

  it("keeps the Save control disabled over the length limit", () => {
    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "x".repeat(10_001),
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit: vi.fn(),
    });

    expect(screen.getByRole("button", { name: "Edit.save" })).toBeDisabled();
  });

  it("disables both controls while the edit is saving", () => {
    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original fixed",
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit: vi.fn(),
      isSavingEdit: true,
    });

    expect(screen.getByRole("button", { name: "Edit.save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit.cancel" })).toBeDisabled();
  });

  it("inserts a newline on Enter instead of saving on touch devices", () => {
    const matchMediaSpy = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
    const onSaveEdit = vi.fn();

    try {
      renderRow({
        message: userMessage({ content: "Original" }),
        currentUserId: "user-1",
        onStartEdit: vi.fn(),
        isEditing: true,
        editDraft: "Original fixed",
        onEditDraftChange: vi.fn(),
        onCancelEdit: vi.fn(),
        onSaveEdit,
      });

      const editor = screen.getByRole("textbox");
      editor.focus();
      fireEvent.keyDown(editor, { key: "Enter" });

      expect(onSaveEdit).not.toHaveBeenCalled();
      expect(editor.querySelector("br")).not.toBeNull();
    } finally {
      matchMediaSpy.mockRestore();
    }
  });

  it("places the caret at the end of the draft when edit mode opens", () => {
    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original fixed",
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit: vi.fn(),
    });

    const editor = screen.getByRole("textbox");
    expect(document.activeElement).toBe(editor);
    const selection = window.getSelection();
    expect(selection?.rangeCount).toBeGreaterThan(0);
    const range = selection?.getRangeAt(0);
    expect(range?.collapsed).toBe(true);
    const prefix = range?.cloneRange();
    prefix?.selectNodeContents(editor);
    prefix?.setEnd(range?.endContainer as Node, range?.endOffset ?? 0);
    expect(prefix?.toString()).toBe("Original fixed");
  });

  it("saves on Enter and cancels on Escape while editing", async () => {
    const user = userEvent.setup();
    const onSaveEdit = vi.fn();
    const onCancelEdit = vi.fn();

    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original fixed",
      onEditDraftChange: vi.fn(),
      onCancelEdit,
      onSaveEdit,
    });

    const editor = screen.getByRole("textbox");
    editor.focus();

    await user.keyboard("{Enter}");
    expect(onSaveEdit).toHaveBeenCalledTimes(1);
    expect(onSaveEdit).toHaveBeenCalledWith("Original fixed");

    await user.keyboard("{Escape}");
    expect(onCancelEdit).toHaveBeenCalledTimes(1);
  });

  it("does not save on Shift+Enter while editing", async () => {
    const user = userEvent.setup();
    const onSaveEdit = vi.fn();
    const onCancelEdit = vi.fn();

    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original fixed",
      onEditDraftChange: vi.fn(),
      onCancelEdit,
      onSaveEdit,
    });

    screen.getByRole("textbox").focus();
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(onSaveEdit).not.toHaveBeenCalled();
    expect(onCancelEdit).not.toHaveBeenCalled();
  });

  it("cancels on Enter when draft is unchanged", async () => {
    const user = userEvent.setup();
    const onSaveEdit = vi.fn();
    const onCancelEdit = vi.fn();

    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original",
      onEditDraftChange: vi.fn(),
      onCancelEdit,
      onSaveEdit,
    });

    screen.getByRole("textbox").focus();
    await user.keyboard("{Enter}");
    expect(onSaveEdit).not.toHaveBeenCalled();
    expect(onCancelEdit).toHaveBeenCalledTimes(1);
  });

  it("saves live editor value on Enter even if draft prop is stale", async () => {
    const user = userEvent.setup();
    const onSaveEdit = vi.fn();

    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      // Parent draft still original (stale) while DOM has been typed into.
      editDraft: "Original",
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit,
    });

    const editor = screen.getByRole("textbox");
    editor.focus();
    editor.textContent = "Original fixed live";
    await user.keyboard("{Enter}");
    expect(onSaveEdit).toHaveBeenCalledWith("Original fixed live");
  });

  it("cancels on blur when draft is unchanged", async () => {
    const user = userEvent.setup();
    const onCancelEdit = vi.fn();

    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original",
      onEditDraftChange: vi.fn(),
      onCancelEdit,
      onSaveEdit: vi.fn(),
    });

    const editor = screen.getByRole("textbox");
    editor.focus();
    await user.tab();
    await waitFor(() => {
      expect(onCancelEdit).toHaveBeenCalledTimes(1);
    });
  });

  it("does not cancel on blur when draft is dirty", async () => {
    vi.useFakeTimers();
    try {
      const onCancelEdit = vi.fn();

      renderRow({
        message: userMessage({ content: "Original" }),
        currentUserId: "user-1",
        onStartEdit: vi.fn(),
        isEditing: true,
        editDraft: "Original fixed",
        onEditDraftChange: vi.fn(),
        onCancelEdit,
        onSaveEdit: vi.fn(),
      });

      const editor = screen.getByRole("textbox");
      editor.focus();
      await act(async () => {
        fireEvent.blur(editor);
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(onCancelEdit).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not cancel on blur when live DOM is dirty but draft prop is stale", async () => {
    vi.useFakeTimers();
    try {
      const onCancelEdit = vi.fn();

      renderRow({
        message: userMessage({ content: "Original" }),
        currentUserId: "user-1",
        onStartEdit: vi.fn(),
        isEditing: true,
        editDraft: "Original",
        onEditDraftChange: vi.fn(),
        onCancelEdit,
        onSaveEdit: vi.fn(),
      });

      const editor = screen.getByRole("textbox");
      editor.focus();
      editor.textContent = "Original fixed live";
      await act(async () => {
        fireEvent.blur(editor);
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(onCancelEdit).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels on Enter when draft is empty", async () => {
    const user = userEvent.setup();
    const onSaveEdit = vi.fn();
    const onCancelEdit = vi.fn();

    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "",
      onEditDraftChange: vi.fn(),
      onCancelEdit,
      onSaveEdit,
    });

    screen.getByRole("textbox").focus();
    await user.keyboard("{Enter}");
    expect(onSaveEdit).not.toHaveBeenCalled();
    expect(onCancelEdit).toHaveBeenCalledTimes(1);
  });

  it("inserts a newline on Ctrl+Enter instead of saving while editing", async () => {
    const user = userEvent.setup();
    const onSaveEdit = vi.fn();

    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Original fixed",
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit,
    });

    const editor = screen.getByRole("textbox");
    editor.focus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSaveEdit).not.toHaveBeenCalled();
    expect(editor.querySelector("br")).not.toBeNull();
  });

  it("chips a roster User mention in the edit composer", () => {
    renderRow({
      message: userMessage({
        content: "@b0user:andreas-osberghaus please look",
      }),
      currentUserId: "b0user",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "@b0user:andreas-osberghaus please look",
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit: vi.fn(),
      usersById: new Map([
        ["b0user", { id: "b0user", name: "Andreas Osberghaus" }],
      ]),
    });

    const editor = screen.getByRole("textbox");
    const chip = editor.querySelector("[data-mention-key='b0user']");
    expect(chip).not.toBeNull();
    expect(chip).toHaveTextContent("@Andreas Osberghaus");
    expect(editor.textContent).not.toContain("b0user");
    expect(editor.closest(".border-input")).not.toBeNull();
  });

  it("saves persist @id:slug after editing a chipped User mention", async () => {
    const user = userEvent.setup();
    const onSaveEdit = vi.fn();

    renderRow({
      message: userMessage({
        content: "@b0user:andreas-osberghaus please look",
      }),
      currentUserId: "b0user",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "@b0user:andreas-osberghaus please look",
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit,
      usersById: new Map([
        ["b0user", { id: "b0user", name: "Andreas Osberghaus" }],
      ]),
    });

    const editor = screen.getByRole("textbox");
    editor.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
    await user.keyboard(" again{Enter}");

    expect(onSaveEdit).toHaveBeenCalledWith(
      "@b0user:andreas-osberghaus please look again",
    );
  });

  it("edit count uses trimmed length so trailing whitespace does not look over limit", () => {
    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      isEditing: true,
      editDraft: `${"a".repeat(10_000)}  `,
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit: vi.fn(),
    });

    expect(screen.getByText("composerCharacterCount 10000/10000")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("edit over-limit uses the same trimmed length as the count", () => {
    renderRow({
      message: userMessage({ content: "Original" }),
      currentUserId: "user-1",
      isEditing: true,
      editDraft: `${"a".repeat(10_001)}  `,
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit: vi.fn(),
    });

    expect(screen.getByRole("alert")).toHaveTextContent("composerTooLongHint");
    expect(screen.getByText("composerCharacterCount 10001/10000")).toBeTruthy();
  });

  it("shows Delete in the sheet for the author and calls onDelete after confirm", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();

    renderRow({
      currentUserId: "user-1",
      onDelete,
      onQuote: vi.fn(),
    });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Message.delete",
      }),
    );

    const confirmDialog = await screen.findByRole("alertdialog");
    expect(
      within(confirmDialog).getByText("Message.deleteConfirm"),
    ).toBeInTheDocument();

    await user.click(
      within(confirmDialog).getByRole("button", { name: "Message.delete" }),
    );

    expect(onDelete).toHaveBeenCalledWith(
      expect.objectContaining({ id: "message-1" }),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("asks to delete a private note in the Self Direct", async () => {
    const user = userEvent.setup();

    renderRow({
      currentUserId: "user-1",
      onDelete: vi.fn(),
      onQuote: vi.fn(),
      isSelfDirect: true,
    });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Message.delete",
      }),
    );

    const confirmDialog = await screen.findByRole("alertdialog");
    expect(
      within(confirmDialog).getByText("Message.deleteNoteTitle"),
    ).toBeInTheDocument();
    expect(
      within(confirmDialog).getByText("Message.deleteNoteConfirm"),
    ).toBeInTheDocument();
    expect(
      within(confirmDialog).queryByText("Message.deleteConfirm"),
    ).not.toBeInTheDocument();
  });

  it("cancels delete without calling onDelete", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();

    renderRow({
      currentUserId: "user-1",
      onDelete,
      onQuote: vi.fn(),
    });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Message.delete",
      }),
    );

    const confirmDialog = await screen.findByRole("alertdialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "Actions.cancel" }),
    );

    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("does not show Delete for other authors", async () => {
    const user = userEvent.setup();
    renderRow({
      currentUserId: "user-2",
      onDelete: vi.fn(),
      onQuote: vi.fn(),
    });

    await user.click(screen.getByRole("button", { name: "Actions.more" }));
    expect(
      within(screen.getByRole("dialog")).queryByRole("button", {
        name: "Message.delete",
      }),
    ).not.toBeInTheDocument();
  });

  it("shows a tombstone and hides message actions when deleted", () => {
    renderRow({
      currentUserId: "user-1",
      onDelete: vi.fn(),
      onQuote: vi.fn(),
      message: userMessage({
        content: "",
        deletedAt: new Date("2026-07-02T10:00:00.000Z"),
      }),
    });

    expect(screen.getByText("Message.deleted")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Actions.more" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Message.delete" }),
    ).not.toBeInTheDocument();
  });

  it("renders Slack-style unfurl cards below the message body", () => {
    renderRow({
      message: userMessage({
        content: "Check https://example.com/article",
        unfurls: [
          {
            url: "https://example.com/article",
            title: "Example Article",
            description: "A short summary of the page.",
            imageUrl: "https://cdn.example.com/og.png",
            siteName: "Example",
          },
        ],
      }),
    });

    const card = screen.getByTestId("room-message-unfurl");
    expect(card).toHaveAttribute("href", "https://example.com/article");
    expect(card).toHaveAttribute("target", "_blank");
    expect(card).toHaveAttribute("rel", "noopener noreferrer");
    // Hug content (thumbnail / text); do not stretch muted background full row.
    // Cap at 25rem to match the Apple card, and at 100% so a phone/thread
    // column narrower than 400px does not clip the card.
    expect(card).toHaveClass(
      "inline-block",
      "w-fit",
      "max-w-[min(100%,25rem)]",
    );
    expect(card).not.toHaveClass("w-full");
    expect(card).not.toHaveClass("max-w-full");
    expect(card).not.toHaveClass("max-w-100");
    expect(card).toHaveTextContent("Example");
    expect(card).toHaveTextContent("Example Article");
    expect(card).toHaveTextContent("A short summary of the page.");
    const unfurlImage = screen.getByRole("img", { name: /Example Article/ });
    expect(unfurlImage).toHaveAttribute(
      "src",
      "https://cdn.example.com/og.png",
    );
    // Fill the text column so the image edge lines up with the title. Until
    // the image loads its box is the cap itself, so a row scrolled into a
    // virtualized list does not grow under the reader.
    expect(unfurlImage).toHaveClass("h-50", "w-full", "object-cover");
    fireEvent.load(unfurlImage);
    // The remembered `width`/`height` attributes supply the ratio, so a wide
    // preview keeps its own height under the cap and only a tall one is
    // cropped by `object-cover`.
    expect(unfurlImage).toHaveClass(
      "h-auto",
      "max-h-50",
      "w-full",
      "object-cover",
    );
    expect(unfurlImage).not.toHaveClass("w-auto", "max-w-full");
    // Markdown body still present (links stay clickable in body).
    expect(screen.getByTestId("room-message-body")).toHaveTextContent(
      "Check https://example.com/article",
    );
  });

  it("keeps a title-only card when the preview image fails and there is no description", () => {
    // Some image hosts (X) answer 403 to browsers that carry their login
    // cookie; the link is still worth a labelled card.
    renderRow({
      message: userMessage({
        content: "https://youtube.com/watch?v=1",
        unfurls: [
          {
            url: "https://youtube.com/watch?v=1",
            title: "Watch",
            description: null,
            imageUrl: "https://cdn.example.com/broken.jpg",
            siteName: "YouTube",
          },
        ],
      }),
    });

    fireEvent.error(
      screen.getByRole("img", { name: "Preview image for Watch" }),
    );

    const card = screen.getByTestId("room-message-unfurl");
    expect(card).toHaveAttribute("href", "https://youtube.com/watch?v=1");
    expect(card).toHaveTextContent("YouTube");
    expect(card).toHaveTextContent("Watch");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("shows a replacement thumbnail after a later scrape when the first image failed", () => {
    const coworkersById = new Map();
    const coworkersBySlug = new Map();
    const first = userMessage({
      content: "https://youtube.com/watch?v=1",
      unfurls: [
        {
          url: "https://youtube.com/watch?v=1",
          title: "Watch",
          description: null,
          imageUrl: "https://cdn.example.com/broken.jpg",
          siteName: "YouTube",
        },
      ],
    });

    const { rerender } = render(
      <ChatMessageRow
        message={first}
        coworkersById={coworkersById}
        coworkersBySlug={coworkersBySlug}
        onToggleReaction={vi.fn()}
      />,
    );

    fireEvent.error(
      screen.getByRole("img", { name: "Preview image for Watch" }),
    );
    expect(screen.getByTestId("room-message-unfurl")).toHaveTextContent(
      "Watch",
    );
    expect(screen.queryByRole("img")).not.toBeInTheDocument();

    rerender(
      <ChatMessageRow
        message={{
          ...first,
          unfurls: [
            {
              url: "https://youtube.com/watch?v=1",
              title: "Watch",
              description: null,
              imageUrl: "https://cdn.example.com/ok.jpg",
              siteName: "YouTube",
            },
          ],
        }}
        coworkersById={coworkersById}
        coworkersBySlug={coworkersBySlug}
        onToggleReaction={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("img", { name: "Preview image for Watch" }),
    ).toHaveAttribute("src", "https://cdn.example.com/ok.jpg");
  });

  it("keeps the unfurl card when the preview image fails and a description remains", () => {
    renderRow({
      message: userMessage({
        content: "https://example.com/article",
        unfurls: [
          {
            url: "https://example.com/article",
            title: "Example Article",
            description: "A short summary of the page.",
            imageUrl: "https://cdn.example.com/broken.jpg",
            siteName: "Example",
          },
        ],
      }),
    });

    fireEvent.error(
      screen.getByRole("img", { name: "Preview image for Example Article" }),
    );

    const card = screen.getByTestId("room-message-unfurl");
    expect(card).toHaveTextContent("Example Article");
    expect(card).toHaveTextContent("A short summary of the page.");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("omits title-only unfurl cards that have no image and no description", () => {
    renderRow({
      message: userMessage({
        content: "Check [Sentry](https://masumi.sentry.io)",
        unfurls: [
          {
            url: "https://masumi.sentry.io",
            title: "Sign In | Sentry",
            description: null,
            imageUrl: null,
            siteName: "masumi.sentry.io",
          },
          {
            url: "https://resend.com",
            title: "Resend",
            description: "  ",
            imageUrl: null,
            siteName: "resend.com",
          },
        ],
      }),
    });

    expect(
      screen.queryByTestId("room-message-unfurls"),
    ).not.toBeInTheDocument();
  });

  it("renders only unfurls that have an image or a description", () => {
    renderRow({
      message: userMessage({
        content:
          "See [Sentry](https://masumi.sentry.io) and https://example.com/article",
        unfurls: [
          {
            url: "https://masumi.sentry.io",
            title: "Sign In | Sentry",
            description: null,
            imageUrl: null,
            siteName: "masumi.sentry.io",
          },
          {
            url: "https://example.com/article",
            title: "Example Article",
            description: "A short summary of the page.",
            imageUrl: null,
            siteName: "Example",
          },
        ],
      }),
    });

    const cards = screen.getAllByTestId("room-message-unfurl");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent("Example Article");
    expect(cards[0]).toHaveTextContent("A short summary of the page.");
    expect(screen.queryByText("Sign In | Sentry")).not.toBeInTheDocument();
  });

  it("omits unfurl cards when unfurls are null or empty", () => {
    const { rerender } = render(
      <ChatMessageRow
        message={userMessage({ unfurls: null })}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        onToggleReaction={vi.fn()}
      />,
    );
    expect(
      screen.queryByTestId("room-message-unfurls"),
    ).not.toBeInTheDocument();

    rerender(
      <ChatMessageRow
        message={userMessage({ unfurls: [] })}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        onToggleReaction={vi.fn()}
      />,
    );
    expect(
      screen.queryByTestId("room-message-unfurls"),
    ).not.toBeInTheDocument();
  });

  it("keeps file chips unchanged when unfurls are present", () => {
    renderRow({
      message: userMessage({
        content:
          "[report.pdf](https://files.example.com/report.pdf)\n\nand https://example.com",
        unfurls: [
          {
            url: "https://example.com",
            title: "Example",
            description: "Example description",
            imageUrl: null,
            siteName: null,
          },
        ],
      }),
    });

    expect(
      screen.getByTestId("room-message-attachment-row"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("chip")).toHaveTextContent("report.pdf");
    expect(screen.getByTestId("room-message-unfurl")).toHaveTextContent(
      "Example",
    );
  });

  it("shows a remove control on each unfurl for the author", () => {
    renderRow({
      currentUserId: "user-1",
      onRemoveUnfurl: vi.fn(),
      message: userMessage({
        content: "Check https://ably.com https://resend.com",
        unfurls: [
          {
            url: "https://ably.com",
            title: "Ably",
            description: "Realtime messaging",
            imageUrl: null,
            siteName: "Ably",
          },
          {
            url: "https://resend.com",
            title: "Resend",
            description: "Email for developers",
            imageUrl: null,
            siteName: "Resend",
          },
        ],
      }),
    });

    expect(
      screen.getByRole("button", { name: "Remove link preview: Ably" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Remove link preview: Resend" }),
    ).toBeInTheDocument();
  });

  it("places the unfurl remove control on the card corner and only on that card's hover", () => {
    renderRow({
      currentUserId: "user-1",
      onRemoveUnfurl: vi.fn(),
      message: userMessage({
        content: "Check https://ably.com",
        unfurls: [
          {
            url: "https://ably.com",
            title: "Ably",
            description: "Realtime messaging",
            imageUrl: null,
            siteName: "Ably",
          },
        ],
      }),
    });

    const button = screen.getByRole("button", {
      name: "Remove link preview: Ably",
    });
    expect(button.parentElement?.className).toContain("group/unfurl");
    expect(button.className).toContain("group-hover/unfurl:");
    expect(button.className).not.toMatch(
      /(^|\s)\[@media\(hover:hover\)\]:group-hover:/,
    );
    expect(button.className).toContain("translate-x-1/2");
    expect(button.className).toContain("-translate-y-1/2");
  });

  it("does not show unfurl remove for another member", () => {
    renderRow({
      currentUserId: "user-2",
      onRemoveUnfurl: vi.fn(),
      message: userMessage({
        content: "Check https://example.com",
        unfurls: [
          {
            url: "https://example.com",
            title: "Example",
            description: "Example description",
            imageUrl: null,
            siteName: "Example",
          },
        ],
      }),
    });

    expect(
      screen.queryByRole("button", { name: /Remove link preview/ }),
    ).not.toBeInTheDocument();
  });

  it("does not show unfurl remove on a coworker-authored message", () => {
    renderRow({
      currentUserId: "user-1",
      onRemoveUnfurl: vi.fn(),
      message: coworkerMessage({
        content: "Check https://example.com",
        unfurls: [
          {
            url: "https://example.com",
            title: "Example",
            description: "Example description",
            imageUrl: null,
            siteName: "Example",
          },
        ],
      }),
    });

    expect(screen.getByTestId("room-message-unfurl")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Remove link preview/ }),
    ).not.toBeInTheDocument();
  });

  it("calls onRemoveUnfurl with that card URL and does not open a confirm dialog", async () => {
    const user = userEvent.setup();
    const onRemoveUnfurl = vi.fn();
    const message = userMessage({
      content: "Check https://ably.com",
      unfurls: [
        {
          url: "https://ably.com",
          title: "Ably",
          description: "Realtime messaging",
          imageUrl: null,
          siteName: "Ably",
        },
      ],
    });

    renderRow({
      currentUserId: "user-1",
      onRemoveUnfurl,
      message,
    });

    await user.click(
      screen.getByRole("button", { name: "Remove link preview: Ably" }),
    );

    expect(onRemoveUnfurl).toHaveBeenCalledWith(message, "https://ably.com");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});

describe("ChatMessageRow uncertain MCP writes", () => {
  it("asks the owner of the bot about them", () => {
    renderRow({ message: sokoBotMessage(), currentUserId: "user-1" });

    expect(screen.getByTestId("uncertain-actions")).toBeTruthy();
  });

  it("asks no one else", () => {
    renderRow({ message: sokoBotMessage(), currentUserId: "user-2" });

    expect(screen.queryByTestId("uncertain-actions")).toBeNull();
  });
});

describe("ChatMessageRow coworker Thought", () => {
  it("does not show Calling on the parent while waiting for a Thought shell", () => {
    renderRow({
      message: userMessage({
        content: "@Noodles which org has the most members?",
        createdAt: new Date("2026-08-10T12:00:00.000Z"),
        mentions: [
          {
            id: "mention-1",
            coworkerId: "cow-1",
            sokoBotId: null,
            status: "sent",
            responseMessageId: null,
          },
        ],
      }),
      coworkersById: new Map([
        [
          "cow-1",
          {
            id: "cow-1",
            name: "Noodles",
            slug: "noodles",
            caption: null,
            image: null,
            presence: "online",
          },
        ],
      ]),
    });

    expect(
      screen.queryByTestId("coworker-loading-state"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coworker-mention-terminal"),
    ).not.toBeInTheDocument();
  });

  it("hides parent mention chrome once a Thought shell exists", () => {
    renderRow({
      message: userMessage({
        mentions: [
          {
            id: "mention-1",
            coworkerId: "cow-1",
            sokoBotId: null,
            status: "sent",
            responseMessageId: "shell_1",
          },
        ],
      }),
      coworkersById: new Map([
        [
          "cow-1",
          {
            id: "cow-1",
            name: "Noodles",
            slug: "noodles",
            caption: null,
            image: null,
            presence: "online",
          },
        ],
      ]),
    });

    expect(
      screen.queryByTestId("coworker-loading-state"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coworker-mention-terminal"),
    ).not.toBeInTheDocument();
  });

  it("never shows mention fail chrome on the parent message", () => {
    renderRow({
      message: userMessage({
        mentions: [
          {
            id: "m1",
            coworkerId: "cow-1",
            sokoBotId: null,
            status: "failed",
            responseMessageId: null,
          },
        ],
      }),
      coworkersById: new Map([
        [
          "cow-1",
          {
            id: "cow-1",
            name: "Noodles",
            slug: "noodles",
            caption: null,
            image: null,
            presence: "online",
          },
        ],
      ]),
    });
    expect(
      screen.queryByTestId("coworker-mention-terminal"),
    ).not.toBeInTheDocument();
  });

  it("says a coworker couldn't reply, with no elapsed clock", () => {
    renderRow({
      message: coworkerMessage({
        content: "",
        metadata: {
          mention_id: "mention_1",
          mention_failed: true,
        },
      }),
    });

    const card = screen.getByTestId("coworker-mention-failed");
    expect(card).toHaveTextContent("MentionStatus.failed");
    // No source message on the shell: nothing proves the message was kept.
    expect(card).toHaveTextContent("MentionStatus.failedBody");
    expect(card).not.toHaveTextContent("MentionStatus.failedSaved");
    expect(screen.queryByTestId("live-stream-elapsed")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coworker-thought-trace"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("coworker-mention-retry"),
    ).not.toBeInTheDocument();
  });

  it("explains that a Soko Bot hit its usage limit", () => {
    renderRow({
      message: sokoBotMessage({
        content: "",
        metadata: {
          mention_id: "mention_1",
          mention_failed: true,
          mention_failure: { kind: "ai_budget_exceeded" },
        },
      }),
    });

    expect(screen.getByTestId("coworker-mention-failed")).toHaveTextContent(
      "aiBudgetExceeded",
    );
  });

  it("shows the generic failure copy for an unclassified Soko Bot reply", () => {
    renderRow({
      message: sokoBotMessage({
        content: "",
        metadata: {
          mention_id: "mention_1",
          mention_failed: true,
          mention_failure: {
            kind: "GatewayInternalServerError",
            message: "Raw provider diagnostic",
          },
        },
      }),
    });

    const card = screen.getByTestId("coworker-mention-failed");
    expect(card).not.toHaveTextContent("Raw provider diagnostic");
    expect(card).toHaveTextContent("generic");
  });

  it("uses the translated failure copy for a background run", () => {
    renderRow({
      message: sokoBotMessage({
        content: "Raw provider diagnostic",
        metadata: {
          soko_bot: {
            turn_id: "turn-1",
            background_run_title: "Review",
            background_failure_kind: "unknown",
          },
        },
      }),
    });

    expect(
      screen.queryByText("Raw provider diagnostic"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("backgroundFailed generic")).toBeInTheDocument();
  });

  it("keeps the owner mention on a translated background failure", () => {
    renderRow({
      message: sokoBotMessage({
        content: "@owner Raw provider diagnostic",
        metadata: {
          soko_bot: {
            turn_id: "turn-1",
            background_run_title: "Review",
            background_failure_kind: "unknown",
          },
        },
      }),
      usersById: new Map([["owner", { id: "owner", name: "Ada Owner" }]]),
    });

    const mention = screen.getByText(
      /data-direct-kind="human" data-direct-id="owner">@Ada Owner<\/span>/,
    );
    const copy = screen.getByText("backgroundFailed generic");
    expect(mention.compareDocumentPosition(copy)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(
      screen.queryByText("Raw provider diagnostic"),
    ).not.toBeInTheDocument();
  });

  it("shows the stopped-reply copy when a Soko Bot reply is cancelled", () => {
    renderRow({
      message: sokoBotMessage({
        content: "",
        metadata: {
          mention_id: "mention_1",
          mention_failed: true,
          mention_failure: { kind: "turn_cancelled" },
        },
      }),
    });

    const card = screen.getByTestId("coworker-mention-failed");
    expect(card).toHaveTextContent("MentionStatus.failedBody");
    expect(card).not.toHaveTextContent("generic");
  });

  it("shows a Soko Bot's live Thinking with its latest step and elapsed clock", () => {
    renderRow({
      message: sokoBotMessage({
        content: "",
        metadata: {
          streaming: true,
          mention_id: "mention_1",
          reasoning: [{ type: "reasoning", text: "Reading the calendar" }],
          thought_timing_ms: { start: Date.now() - 3000 },
        },
      }),
    });

    const trace = screen.getByTestId("coworker-thought-trace");
    expect(trace).toHaveAttribute("data-working", "true");
    expect(trace).toHaveTextContent("Reading the calendar");
    expect(screen.getByTestId("live-stream-elapsed")).toBeInTheDocument();
  });

  it("says a Soko Bot couldn't reply and the message is saved", () => {
    renderRow({
      message: sokoBotMessage({
        content: "",
        metadata: {
          mention_id: "mention_1",
          mention_failed: true,
          in_reply_to_message_id: "source-1",
          soko_bot: { turn_id: "turn-1" },
        },
      }),
    });

    const card = screen.getByTestId("coworker-mention-failed");
    expect(card).toHaveAttribute("role", "status");
    expect(card).toHaveTextContent("MentionStatus.failed");
    expect(card).toHaveTextContent("messageSaved");
  });

  it("shows Retry on a failed mention shell for the mentioner", async () => {
    const user = userEvent.setup();
    const onRetryMention = vi.fn();
    const message = coworkerMessage({
      content: "",
      metadata: {
        mention_id: "mention_1",
        mention_failed: true,
        in_reply_to_message_id: "source-1",
      },
    });

    renderRow({ message, onRetryMention });

    expect(screen.getByTestId("coworker-mention-failed")).toHaveTextContent(
      "MentionStatus.failed",
    );
    await user.click(screen.getByTestId("coworker-mention-retry"));
    expect(onRetryMention).toHaveBeenCalledWith(message);
    expect(screen.getByTestId("coworker-mention-retry")).toHaveTextContent(
      "MentionStatus.retry",
    );
  });

  it.each([
    [
      "runtime_offline",
      "MentionStatus.offline",
      "MentionStatus.offlineBody",
      true,
    ],
    [
      "runtime_interrupted",
      "MentionStatus.interrupted",
      "MentionStatus.interruptedBody",
      false,
    ],
    [
      "runtime_owner_only",
      "MentionStatus.failed",
      "MentionStatus.ownerOnly",
      false,
    ],
    [
      "runtime_failed",
      "MentionStatus.failed",
      "MentionStatus.agentFailedBody",
      false,
    ],
  ])(
    "says why a Coworker runtime did not answer (%s)",
    (kind, title, body, retry) => {
      renderRow({
        message: coworkerMessage({
          content: "",
          metadata: {
            mention_id: "mention_1",
            mention_failed: true,
            mention_failure: { kind },
            in_reply_to_message_id: "source-1",
          },
        }),
        onRetryMention: vi.fn(),
      });

      const card = screen.getByTestId("coworker-mention-failed");
      expect(card).toHaveTextContent(title);
      expect(card).toHaveTextContent(body);
      expect(screen.queryByTestId("coworker-mention-retry") !== null).toBe(
        retry,
      );
    },
  );

  it("shows the Thought header on empty stream overlay, not the pixel grid", () => {
    renderRow({
      message: coworkerMessage({
        id: "stream:asst-1",
        content: "",
        metadata: { streaming: true },
      }),
    });

    const trace = screen.getByTestId("coworker-thought-trace");
    expect(trace).toHaveAttribute("data-working", "true");
    expect(trace).toHaveTextContent("reasoning.thinking");
    expect(screen.getByTestId("live-stream-elapsed")).toBeInTheDocument();
    expect(
      screen.queryByTestId("coworker-loading-state"),
    ).not.toBeInTheDocument();
  });

  it("shows the Thought trace on a Soko Bot mention placeholder", () => {
    renderRow({
      message: sokoBotMessage({
        id: "msg-bot-1",
        content: "",
        metadata: {
          streaming: true,
          mention_id: "mention-1",
          reasoning: [{ type: "reasoning", text: "Creating a Task" }],
        },
      }),
    });

    const trace = screen.getByTestId("coworker-thought-trace");
    expect(trace).toHaveAttribute("data-working", "true");
    expect(trace).toHaveTextContent("reasoning.thinking");
    expect(screen.getByTestId("coworker-thought-body")).toHaveTextContent(
      "Creating a Task",
    );
  });

  it("shows working Thought trace with live beat on stream overlay", () => {
    renderRow({
      message: coworkerMessage({
        id: "stream:asst-2",
        content: "",
        metadata: {
          streaming: true,
          reasoning: [
            {
              type: "reasoning",
              text: "Counting registrations in last 30 days",
            },
          ],
        },
      }),
    });

    const trace = screen.getByTestId("coworker-thought-trace");
    expect(trace).toHaveAttribute("data-working", "true");
    expect(trace).toHaveTextContent("reasoning.thinking");
    const body = screen.getByTestId("coworker-thought-body");
    expect(body).toHaveTextContent("Counting registrations in last 30 days");
    expect(body.className).toMatch(/line-clamp-3/);
    expect(
      within(trace).getByTestId("live-stream-elapsed"),
    ).toBeInTheDocument();
  });

  it("stacks blank-line Thought beats and keeps elapsed on the header", () => {
    renderRow({
      message: coworkerMessage({
        id: "stream:asst-beats",
        content: "",
        metadata: {
          streaming: true,
          reasoning: [
            {
              type: "reasoning",
              text: "Analyzing the request...\n\nProcessing load skill results......",
            },
          ],
        },
      }),
    });

    const body = screen.getByTestId("coworker-thought-body");
    const steps = body.querySelectorAll("p");
    expect(steps).toHaveLength(2);
    expect(steps[0]).toHaveTextContent("Analyzing the request...");
    expect(steps[1]).toHaveTextContent("Processing load skill results......");
    expect(
      within(screen.getByTestId("coworker-thought-trace")).getByTestId(
        "live-stream-elapsed",
      ),
    ).toBeInTheDocument();
  });

  it("shows whole-second elapsed on the live Loading row from 10s", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-10T12:00:10.000Z"));
    try {
      renderRow({
        message: coworkerMessage({
          id: "stream:asst-elapsed",
          content: "",
          createdAt: new Date("2026-08-10T12:00:00.000Z"),
          metadata: { streaming: true },
        }),
      });
      expect(screen.getByTestId("live-stream-elapsed")).toHaveTextContent(
        "10s",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps stream overlay thinking elapsed across remount", () => {
    vi.useFakeTimers();
    const createdAt = new Date("2026-08-10T12:00:00.000Z");
    const message = coworkerMessage({
      id: "stream:asst-remount",
      content: "",
      createdAt,
      metadata: { streaming: true },
    });
    try {
      vi.setSystemTime(new Date("2026-08-10T12:00:45.000Z"));
      const { unmount } = render(
        <ChatMessageRow
          message={message}
          coworkersById={new Map()}
          coworkersBySlug={new Map()}
          onToggleReaction={vi.fn()}
        />,
      );
      expect(screen.getByTestId("live-stream-elapsed")).toHaveTextContent(
        "45s",
      );
      unmount();
      vi.setSystemTime(new Date("2026-08-10T12:01:05.000Z"));
      render(
        <ChatMessageRow
          message={message}
          coworkersById={new Map()}
          coworkersBySlug={new Map()}
          onToggleReaction={vi.fn()}
        />,
      );
      expect(screen.getByTestId("live-stream-elapsed")).toHaveTextContent(
        "1m 5s",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows collapsed Thought disclosure with duration when metadata has Thought", async () => {
    const user = userEvent.setup();
    renderRow({
      message: coworkerMessage({
        content: "There were 142 new registrations.",
        metadata: {
          reasoning: [{ type: "reasoning", text: "Queried user table." }],
          thought_timing_ms: { start: 1_000, end: 64_000 },
        },
      }),
    });

    expect(
      screen.getByText("There were 142 new registrations."),
    ).toBeInTheDocument();

    const toggle = screen.getByRole("button", {
      name: "Thought for 1m 3s",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("coworker-thought-body")).not.toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("coworker-thought-body")).toBeVisible();
    expect(screen.getByTestId("coworker-thought-body")).toHaveTextContent(
      "Queried user table.",
    );
  });

  it("uses expand label when Thought exists without valid timing", () => {
    renderRow({
      message: coworkerMessage({
        content: "Answer body",
        metadata: {
          reasoning: [{ type: "reasoning", text: "Some thought" }],
        },
      }),
    });

    expect(
      screen.getByRole("button", { name: /reasoning.expandSteps/i }),
    ).toBeInTheDocument();
  });

  it("omits Thought disclosure when there is no reasoning metadata", () => {
    renderRow({
      message: coworkerMessage({ content: "Plain answer" }),
    });

    expect(
      screen.queryByTestId("coworker-thought-trace"),
    ).not.toBeInTheDocument();
  });
});

describe("ChatMessageRow outbound delivery", () => {
  it("keeps wall-clock time while pending before the spinner delay", () => {
    vi.useFakeTimers();
    try {
      const createdAt = new Date();
      renderRow({
        currentUserId: "user-1",
        message: userMessage({
          id: "pending:turn-1",
          content: "on the train",
          createdAt,
          metadata: {
            client_message_id: "turn-1",
            outbound_delivery_status: "pending",
          },
        }),
      });

      expect(screen.queryByTestId("outbound-delivery-pending")).toBeNull();
      expect(screen.getByRole("time")).toBeInTheDocument();
      expect(screen.queryByTestId("outbound-delivery-failed")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(OUTBOUND_PENDING_SPINNER_DELAY_MS - 1);
      });
      expect(screen.queryByTestId("outbound-delivery-pending")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a quiet spinner after the pending delay elapses", () => {
    vi.useFakeTimers();
    try {
      const createdAt = new Date();
      renderRow({
        currentUserId: "user-1",
        message: userMessage({
          id: "pending:turn-1",
          content: "on the train",
          createdAt,
          metadata: {
            client_message_id: "turn-1",
            outbound_delivery_status: "pending",
          },
        }),
      });

      expect(screen.queryByTestId("outbound-delivery-pending")).toBeNull();

      act(() => {
        vi.advanceTimersByTime(500);
      });

      expect(screen.getByTestId("outbound-delivery-pending")).toBeTruthy();
      expect(
        screen.getByTestId("outbound-delivery-pending-spinner"),
      ).toBeTruthy();
      expect(screen.getByLabelText("Outbound.sending")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles an aged pending spinner on Activity reveal and clears it on confirmation", () => {
    vi.useFakeTimers();
    try {
      const message = userMessage({
        id: "pending:turn-1",
        content: "on the train",
        createdAt: new Date(),
        metadata: {
          client_message_id: "turn-1",
          outbound_delivery_status: "pending",
        },
      });
      const tree = (mode: "visible" | "hidden", row = message) => (
        <Activity mode={mode}>
          <ChatMessageRow
            message={row}
            currentUserId="user-1"
            coworkersById={new Map()}
            coworkersBySlug={new Map()}
          />
        </Activity>
      );
      const { rerender, unmount } = render(tree("visible"));
      rerender(tree("hidden"));
      act(() => {
        vi.advanceTimersByTime(OUTBOUND_PENDING_SPINNER_DELAY_MS);
      });
      expect(screen.queryByTestId("outbound-delivery-pending")).toBeNull();
      rerender(tree("visible"));
      expect(screen.getByTestId("outbound-delivery-pending")).toBeVisible();
      rerender(
        tree("visible", { ...message, id: "confirmed", metadata: null }),
      );
      expect(screen.queryByTestId("outbound-delivery-pending")).toBeNull();
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a brief check in the timestamp slot right after confirm", () => {
    renderRow({
      currentUserId: "user-1",
      message: userMessage({ id: "srv-1", content: "on the train" }),
      showOutboundSentTick: true,
    });

    expect(screen.getByTestId("outbound-delivery-sent")).toBeTruthy();
    expect(screen.getByLabelText("Outbound.sent")).toBeTruthy();
  });

  it("shows wall-clock time once the sent tick window ends", () => {
    renderRow({
      currentUserId: "user-1",
      message: userMessage({ id: "srv-1", content: "on the train" }),
    });

    expect(screen.queryByTestId("outbound-delivery-pending")).toBeNull();
    expect(screen.queryByTestId("outbound-delivery-sent")).toBeNull();
    expect(screen.getByText("on the train")).toBeTruthy();
  });

  it("shows Retry and Remove for a failed send", async () => {
    const user = userEvent.setup();
    const onRetryOutbound = vi.fn();
    const onRemoveOutbound = vi.fn();
    const message = userMessage({
      id: "pending:turn-1",
      content: "on the train",
      metadata: {
        client_message_id: "turn-1",
        outbound_delivery_status: "failed",
      },
    });

    renderRow({
      currentUserId: "user-1",
      message,
      onRetryOutbound,
      onRemoveOutbound,
    });

    expect(screen.getByTestId("outbound-delivery-failed-icon")).toBeTruthy();
    expect(screen.getByTestId("outbound-delivery-failed")).toHaveTextContent(
      "Outbound.failed",
    );
    await user.click(screen.getByRole("button", { name: "Outbound.retry" }));
    expect(onRetryOutbound).toHaveBeenCalledWith(message);
    await user.click(screen.getByRole("button", { name: "Outbound.remove" }));
    expect(onRemoveOutbound).toHaveBeenCalledWith(message);
  });

  it("shows the send failure reason on a failed outbound bubble", () => {
    const message = userMessage({
      id: "pending:turn-1",
      content: "on the train",
      metadata: {
        client_message_id: "turn-1",
        outbound_delivery_status: "failed",
        outbound_error: CHAT_ROOM_MESSAGE_CONTENT_TOO_LONG_MESSAGE,
      },
    });

    renderRow({
      currentUserId: "user-1",
      message,
    });

    const tooLongLabel = `composerTooLong ${message.content.length}/10000`;
    expect(screen.getByTestId("outbound-delivery-failed")).toHaveTextContent(
      tooLongLabel,
    );
    expect(
      screen.getByTestId("outbound-delivery-failed"),
    ).not.toHaveTextContent("Could not send message");
    expect(screen.getByTestId("outbound-delivery-failed-icon")).toHaveAttribute(
      "aria-label",
      tooLongLabel,
    );
  });
});

describe("ChatMessageRow quick reactions", () => {
  const FREQUENTLY_USED_STORAGE_KEY = "sokosumi.emoji-picker.recent.v1";

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  function renderReactableRow(message: ChatRoomMessage = userMessage()) {
    const onToggleReaction = vi.fn();
    render(
      <ChatMessageRow
        message={message}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        onToggleReaction={onToggleReaction}
      />,
    );
    return onToggleReaction;
  }

  function quickReactionButtons() {
    return within(hoverPill() as HTMLElement).getAllByRole("button", {
      name: "Reactions.toggle",
    });
  }

  function storedHistory(): unknown {
    return JSON.parse(
      window.localStorage.getItem(FREQUENTLY_USED_STORAGE_KEY) ?? "[]",
    );
  }

  it("offers three default reactions ahead of the picker", async () => {
    const user = userEvent.setup();
    renderReactableRow();

    await user.hover(screen.getByRole("article"));

    expect(quickReactionButtons().map((button) => button.textContent)).toEqual([
      "👍",
      "❤️",
      "😂",
    ]);
  });

  it("leads with the reader's most used emojis", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      FREQUENTLY_USED_STORAGE_KEY,
      JSON.stringify(["✅", "🚀", "🚀"]),
    );
    renderReactableRow();

    await user.hover(screen.getByRole("article"));

    expect(quickReactionButtons().map((button) => button.textContent)).toEqual([
      "🚀",
      "✅",
      "👍",
    ]);
  });

  it("names each quick reaction by its shortcode", async () => {
    const user = userEvent.setup();
    renderReactableRow();

    await user.hover(screen.getByRole("article"));

    expect(
      quickReactionButtons().map((button) => button.getAttribute("title")),
    ).toEqual([":+1:", ":heart:", ":joy:"]);
  });

  it("marks the emojis the reader already reacted with", async () => {
    const user = userEvent.setup();
    renderReactableRow(
      userMessage({
        reactions: [
          {
            emoji: "👍",
            count: 2,
            reactedByCurrentUser: true,
            reactors: [{ id: "user-1", name: "Ada" }],
          },
          {
            emoji: "❤️",
            count: 1,
            reactedByCurrentUser: false,
            reactors: [{ id: "user-2", name: "Bob" }],
          },
        ],
      }),
    );

    await user.hover(screen.getByRole("article"));

    expect(
      quickReactionButtons().map((button) =>
        button.getAttribute("aria-pressed"),
      ),
    ).toEqual(["true", "false", "false"]);
  });

  it("keeps the order still until the pointer leaves the pill", async () => {
    const user = userEvent.setup();
    renderReactableRow();
    const order = () =>
      quickReactionButtons().map((button) => button.textContent);

    await user.hover(screen.getByRole("article"));
    await user.click(quickReactionButtons()[2]);

    expect(order()).toEqual(["👍", "❤️", "😂"]);

    await user.unhover(hoverPill() as HTMLElement);

    expect(order()).toEqual(["😂", "👍", "❤️"]);
  });

  it("reacts in one click and remembers the emoji", async () => {
    const user = userEvent.setup();
    const message = userMessage();
    const onToggleReaction = renderReactableRow(message);

    await user.hover(screen.getByRole("article"));
    await user.click(quickReactionButtons()[2]);

    expect(onToggleReaction).toHaveBeenCalledWith(message, "😂");
    expect(storedHistory()).toEqual(["😂"]);
  });

  it("counts a repeat click during an in-flight toggle as one use", async () => {
    const user = userEvent.setup();
    const onToggleReaction = renderReactableRow();

    await user.hover(screen.getByRole("article"));
    await user.click(quickReactionButtons()[2]);
    await user.click(quickReactionButtons()[2]);

    expect(onToggleReaction).toHaveBeenCalledTimes(2);
    expect(storedHistory()).toEqual(["😂"]);
  });

  it("does not remember an emoji when the click removes the reader's reaction", async () => {
    const user = userEvent.setup();
    const onToggleReaction = renderReactableRow(
      userMessage({
        reactions: [
          {
            emoji: "👍",
            count: 1,
            reactedByCurrentUser: true,
            reactors: [{ id: "user-1", name: "Ada" }],
          },
        ],
      }),
    );

    await user.hover(screen.getByRole("article"));
    await user.click(quickReactionButtons()[0]);

    expect(onToggleReaction).toHaveBeenCalledTimes(1);
    expect(storedHistory()).toEqual([]);
  });
});

describe("ChatMessageRow hover chrome", () => {
  it("mounts the action pill on the first hover and keeps it", async () => {
    const user = userEvent.setup();
    renderRow({ onQuote: vi.fn() });

    expect(hoverPill()).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reactions.add" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Actions.more" }),
    ).toBeInTheDocument();

    await user.hover(screen.getByRole("article"));

    const pill = hoverPill();
    expect(pill).toBeInTheDocument();
    expect(
      within(pill as HTMLElement).getByRole("button", {
        name: "Reactions.add",
      }),
    ).toBeInTheDocument();

    await user.unhover(screen.getByRole("article"));
    expect(hoverPill()).toBeInTheDocument();
  });

  it("mounts the participant hover cards on the first hover", async () => {
    const user = userEvent.setup();
    renderRow();

    // Avatar and name keep their trigger semantics before any interaction,
    // so the tab order through the row does not change. The mount itself has
    // no role-level observable, so this one assertion reads the trigger slot.
    expect(screen.getAllByRole("button", { name: "Ada" })).toHaveLength(2);
    expect(hoverCardTriggers()).toHaveLength(0);

    await user.hover(screen.getByRole("article"));
    expect(screen.queryByText("ada@example.com")).not.toBeInTheDocument();

    const [avatarTrigger, nameTrigger] = screen.getAllByRole("button", {
      name: "Ada",
    });
    await user.hover(avatarTrigger);
    expect(await screen.findByText("ada@example.com")).toBeInTheDocument();
    await user.unhover(avatarTrigger);
    await waitFor(() => {
      expect(screen.queryByText("ada@example.com")).not.toBeInTheDocument();
    });
    await user.hover(nameTrigger);
    expect(await screen.findByText("ada@example.com")).toBeInTheDocument();
  });

  it("opens the participant card when the first hover lands on the avatar", async () => {
    const user = userEvent.setup();
    renderRow();

    const [avatarTrigger] = screen.getAllByRole("button", { name: "Ada" });
    await user.hover(avatarTrigger);

    expect(await screen.findByText("ada@example.com")).toBeInTheDocument();
  });

  it("keeps keyboard focus on the avatar while the row mounts its chrome", async () => {
    const user = userEvent.setup();
    renderRow({ onQuote: vi.fn() });

    await user.tab();

    const [avatarTrigger] = screen.getAllByRole("button", { name: "Ada" });
    expect(avatarTrigger).toHaveFocus();
    expect(hoverPill()).toBeInTheDocument();
    expect(await screen.findByText("ada@example.com")).toBeInTheDocument();
  });

  it("keeps the chrome across a re-render with a fresh message object", async () => {
    const user = userEvent.setup();
    const row = (content: string) => (
      <ChatMessageRow
        message={userMessage({ content })}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        onToggleReaction={vi.fn()}
        onQuote={vi.fn()}
      />
    );
    const { rerender } = render(row("before merge"));
    await user.hover(screen.getByRole("article"));
    await user.unhover(screen.getByRole("article"));

    rerender(row("after merge"));

    expect(screen.getByText("after merge")).toBeInTheDocument();
    expect(hoverPill()).toBeInTheDocument();
    const [avatarTrigger] = screen.getAllByRole("button", { name: "Ada" });
    await user.hover(avatarTrigger);
    expect(await screen.findByText("ada@example.com")).toBeInTheDocument();
  });

  it("mounts only the action pill on a continuation row", async () => {
    const user = userEvent.setup();
    renderContinuation();

    expect(
      screen.queryByRole("button", { name: "Ada" }),
    ).not.toBeInTheDocument();

    await user.hover(screen.getByRole("article"));

    expect(hoverPill()).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Ada" }),
    ).not.toBeInTheDocument();
  });

  it("mounts the chrome when tabbing lands on the more actions button", async () => {
    const user = userEvent.setup();
    renderContinuation();
    const moreActions = screen.getByRole("button", { name: "Actions.more" });

    // Tab through whatever the body exposes until the always-mounted control
    // has focus; the row must never depend on any other stop existing.
    for (let step = 0; step < 5 && document.activeElement !== moreActions; ) {
      await user.tab();
      step += 1;
    }

    expect(moreActions).toHaveFocus();
    expect(hoverPill()).toBeInTheDocument();

    // The pill mounted after the stop that mounted it, so the next Tab must
    // still walk forward into it rather than leave the row.
    await user.tab();
    expect(
      within(hoverPill() as HTMLElement).getAllByRole("button", {
        name: "Reactions.toggle",
      })[0],
    ).toHaveFocus();
  });

  it("renders no pill for a row being edited even after hover", async () => {
    const user = userEvent.setup();
    renderRow({
      currentUserId: "user-1",
      onStartEdit: vi.fn(),
      isEditing: true,
      editDraft: "Hello",
      onEditDraftChange: vi.fn(),
      onCancelEdit: vi.fn(),
      onSaveEdit: vi.fn(),
    });

    await user.hover(screen.getByRole("article"));

    expect(hoverPill()).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Actions.more" }),
    ).not.toBeInTheDocument();
  });

  it("renders no pill for a pending outbound row even after hover", async () => {
    const user = userEvent.setup();
    renderRow({
      currentUserId: "user-1",
      message: userMessage({
        id: "pending:turn-1",
        metadata: {
          client_message_id: "turn-1",
          outbound_delivery_status: "pending",
        },
      }),
    });

    await user.hover(screen.getByRole("article"));

    expect(hoverPill()).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Actions.more" }),
    ).not.toBeInTheDocument();
  });
});

describe("ChatMessageRow signal tags", () => {
  const signal = {
    tags: ["decisionMade" as const],
    probabilities: {},
    addressedUserIds: [],
    commitmentDueAt: null,
    loopClosedAt: null,
    loopTaskId: null,
    correctedTags: [],
  };

  it("puts the tags on the name line, beside the time", () => {
    renderRow({ message: userMessage({ signal }) });

    const bar = screen.getByTestId("message-signal-bar");
    expect(bar.parentElement?.querySelector("time")).not.toBeNull();
  });

  it("gives a continuation, which has no name line, a row of its own", () => {
    renderContinuation(userMessage({ signal }));

    const bar = screen.getByTestId("message-signal-bar");
    expect(bar.parentElement?.querySelector(":scope > time")).toBeNull();
  });
});

describe("ChatMessageRow bare image links", () => {
  // Markdown is mocked here; room-mention-markdown.test.tsx covers what the
  // flag renders. This suite pins which rows turn it on.
  const gifUrl = "https://media.giphy.com/media/abc123/giphy.gif";
  const row = (message: ChatRoomMessage) => (
    <ChatMessageRow
      message={message}
      coworkersById={new Map()}
      coworkersBySlug={new Map()}
      onToggleReaction={vi.fn()}
    />
  );
  const embeds = () =>
    screen.getByText(gifUrl).getAttribute("data-embed-image-links") === "true";

  it("embeds image links in a settled message", () => {
    renderRow({ message: userMessage({ content: gifUrl }) });

    expect(embeds()).toBe(true);
  });

  it("embeds nothing while a reply streams, then embeds once it settles", () => {
    const { rerender } = render(
      row(coworkerMessage({ id: "stream:turn-1", content: gifUrl })),
    );
    expect(embeds()).toBe(false);

    rerender(row(coworkerMessage({ id: "message-9", content: gifUrl })));
    expect(embeds()).toBe(true);
  });

  it("keeps embedding after an edit", () => {
    const { rerender } = render(row(userMessage({ content: "see below" })));

    rerender(
      row(
        userMessage({
          content: gifUrl,
          editedAt: new Date("2026-07-01T15:00:00.000Z"),
        }),
      ),
    );
    expect(embeds()).toBe(true);
  });
});
