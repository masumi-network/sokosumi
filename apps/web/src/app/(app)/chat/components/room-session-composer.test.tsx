import { CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH } from "@sokosumi/utils";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  type ComponentProps,
  createRef,
  type ReactNode,
  useState,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  composeDraftKey,
  getComposeDraft,
  setComposeDraft,
} from "@/app/chat/utils/compose-draft-storage";
import type { PendingRoomQuote } from "./room-helpers";
import {
  RoomSessionComposer,
  type RoomSessionComposerHandle,
} from "./room-session-composer";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({
    dateTime: () => "",
  }),
}));

vi.mock("@/components/markdown", () => ({
  default: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/utils/compose-upload.client", () => ({
  uploadComposeAttachments: vi.fn(),
}));

// RoomComposer mounts DriveFilePicker, which calls useSession. The real
// better-auth session atom schedules a nanostores unmount timer that can fire
// after happy-dom tears down `window`.
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null }),
}));

describe("RoomSessionComposer draft clear on send", () => {
  const roomId = "room-draft-clear";
  const draftKey = composeDraftKey.room(roomId);

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("clears composer value and localStorage draft after successful send", async () => {
    setComposeDraft(draftKey, {
      text: "typing indicators please",
      attachments: [],
    });

    const onSend = vi.fn().mockResolvedValue({ ok: true });

    render(
      <RoomSessionComposer
        roomId={roomId}
        draftKey={draftKey}
        mentions={{}}
        placeholder="Message"
        pendingQuote={null}
        isSending={false}
        onSend={onSend}
      />,
    );

    const editor = await screen.findByRole("textbox");
    await waitFor(() => {
      expect(editor.textContent).toContain("typing indicators please");
    });

    const form = editor.closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(editor.textContent ?? "").toBe("");
    });
    expect(getComposeDraft(draftKey)).toBeNull();
    expect(window.localStorage.getItem(draftKey)).toBeNull();
  });

  it("does not leave draft in localStorage when send succeeds after typing", async () => {
    const onSend = vi.fn().mockResolvedValue({ ok: true });

    render(
      <RoomSessionComposer
        roomId={roomId}
        draftKey={draftKey}
        mentions={{}}
        placeholder="Message"
        pendingQuote={null}
        isSending={false}
        onSend={onSend}
      />,
    );

    const editor = await screen.findByRole("textbox");
    await act(async () => {
      editor.focus();
      editor.innerHTML = "typing indicators please";
      fireEvent.input(editor);
    });

    await waitFor(() => {
      expect(editor.textContent).toContain("typing indicators please");
    });

    const form = editor.closest("form");
    fireEvent.submit(form!);

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(editor.textContent ?? "").toBe("");
      expect(getComposeDraft(draftKey)).toBeNull();
    });
  });

  it("restores composer when send fails", async () => {
    const onSend = vi.fn().mockResolvedValue({
      ok: false,
      message: "failed",
    });

    render(
      <RoomSessionComposer
        roomId={roomId}
        draftKey={draftKey}
        mentions={{}}
        placeholder="Message"
        pendingQuote={null}
        isSending={false}
        onSend={onSend}
      />,
    );

    const editor = await screen.findByRole("textbox");
    await act(async () => {
      editor.focus();
      editor.innerHTML = "typing indicators please";
      fireEvent.input(editor);
    });

    fireEvent.submit(editor.closest("form")!);

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(editor.textContent).toContain("typing indicators please");
    });
  });

  it("clears editor when submit lands in the same act as the last input", async () => {
    setComposeDraft(draftKey, {
      text: "typing indicators please",
      attachments: [],
    });
    const onSend = vi.fn().mockResolvedValue({ ok: true });

    render(
      <RoomSessionComposer
        roomId={roomId}
        draftKey={draftKey}
        mentions={{}}
        placeholder="Message"
        pendingQuote={null}
        isSending={false}
        onSend={onSend}
      />,
    );

    const editor = await screen.findByRole("textbox");
    await waitFor(() => {
      expect(editor.textContent).toContain("typing indicators please");
    });
    const form = editor.closest("form");
    expect(form).not.toBeNull();

    await act(async () => {
      editor.focus();
      fireEvent.input(editor);
      fireEvent.submit(form!);
    });

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(editor.textContent ?? "").toBe("");
    });
    expect(getComposeDraft(draftKey)).toBeNull();
  });

  it("keeps editor focused after send clears the draft", async () => {
    const onSend = vi.fn().mockResolvedValue({ ok: true });

    render(
      <RoomSessionComposer
        roomId={roomId}
        draftKey={draftKey}
        mentions={{}}
        placeholder="Message"
        pendingQuote={null}
        isSending={false}
        onSend={onSend}
      />,
    );

    const editor = await screen.findByRole("textbox");
    await act(async () => {
      editor.focus();
      editor.innerHTML = "keep the keyboard";
      fireEvent.input(editor);
    });

    expect(editor).toHaveFocus();
    fireEvent.submit(editor.closest("form")!);

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(editor.textContent ?? "").toBe("");
    });
    expect(document.activeElement).toBe(editor);
  });

  it("keeps the draft and explains why send failed when content is over the max", async () => {
    const { toast } = await import("sonner");
    const tooLong = "a".repeat(CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH + 1);
    setComposeDraft(draftKey, {
      text: tooLong,
      attachments: [],
    });
    const onSend = vi.fn();

    render(
      <RoomSessionComposer
        roomId={roomId}
        draftKey={draftKey}
        mentions={{}}
        placeholder="Message"
        pendingQuote={null}
        isSending={false}
        onSend={onSend}
      />,
    );

    const editor = await screen.findByRole("textbox");
    await waitFor(() => {
      expect(editor.textContent?.length).toBe(tooLong.length);
    });

    fireEvent.submit(editor.closest("form")!);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("composerTooLong");
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(editor.textContent).toBe(tooLong);
    expect(getComposeDraft(draftKey)?.text).toBe(tooLong);
  });
});

describe("RoomSessionComposer pasted Message link", () => {
  const roomId = "room-paste";
  const draftKey = composeDraftKey.room(roomId);
  const link = `${window.location.origin}/chat/rooms/room-source?message=msg-1`;
  const quote = {
    messageId: "msg-1",
    authorName: "Alice",
    snippet: "Earlier point about launch risk",
    attachments: [],
    roomId: "room-source",
  };

  beforeEach(() => {
    window.localStorage.clear();
  });

  function pasteText(editor: HTMLElement, text: string) {
    fireEvent.paste(editor, {
      clipboardData: {
        getData: (type: string) => (type === "text/plain" ? text : ""),
      },
    });
  }

  function Harness({
    onSend,
    onResolveMessageLink,
    draftKey: harnessDraftKey = draftKey,
    requireBody,
  }: {
    draftKey?: string;
    requireBody?: boolean;
    onSend: ComponentProps<typeof RoomSessionComposer>["onSend"];
    onResolveMessageLink: ComponentProps<
      typeof RoomSessionComposer
    >["onResolveMessageLink"];
  }) {
    const [pendingQuote, setPendingQuote] = useState<PendingRoomQuote | null>(
      null,
    );
    return (
      <RoomSessionComposer
        roomId={roomId}
        draftKey={harnessDraftKey}
        mentions={{}}
        placeholder="Message"
        pendingQuote={pendingQuote}
        onClearPendingQuote={() => setPendingQuote(null)}
        onSetPendingQuote={setPendingQuote}
        onResolveMessageLink={onResolveMessageLink}
        requireBody={requireBody}
        isSending={false}
        onSend={onSend}
      />
    );
  }

  async function pasteAndAwaitQuote(editor: HTMLElement) {
    pasteText(editor, link);
    // The first quote of a run renders cold; under CI load it took over the
    // default second.
    await screen.findByText(
      "Earlier point about launch risk",
      {},
      { timeout: 5000 },
    );
  }

  it("turns the pasted link into the pending quote and sends it without a body", async () => {
    const onSend = vi.fn().mockResolvedValue({ ok: true });
    const onResolveMessageLink = vi.fn().mockResolvedValue(quote);
    render(
      <Harness onSend={onSend} onResolveMessageLink={onResolveMessageLink} />,
    );

    const editor = await screen.findByRole("textbox");
    editor.focus();
    await pasteAndAwaitQuote(editor);

    expect(onResolveMessageLink).toHaveBeenCalledWith({
      roomId: "room-source",
      messageId: "msg-1",
    });
    await waitFor(() => {
      expect(editor.textContent ?? "").not.toContain("/chat/rooms/");
    });

    fireEvent.submit(editor.closest("form")!);

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(onSend.mock.calls[0]?.[0]).toMatchObject({
      content: "",
      quote: { messageId: "msg-1", roomId: "room-source" },
    });
  });

  it("needs a body with the quote where the room asks for one", async () => {
    const onSend = vi.fn().mockResolvedValue({ ok: true });
    render(
      <Harness
        onSend={onSend}
        onResolveMessageLink={vi.fn().mockResolvedValue(quote)}
        requireBody
      />,
    );

    const editor = await screen.findByRole("textbox");
    editor.focus();
    await pasteAndAwaitQuote(editor);
    fireEvent.submit(editor.closest("form")!);

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText("Earlier point about launch risk")).toBeTruthy();
  });

  it("keeps the sender's own text around the pasted link", async () => {
    const onSend = vi.fn().mockResolvedValue({ ok: true });
    // Resolving takes a server round trip; the editor has painted the paste
    // by the time the quote comes back.
    const onResolveMessageLink = vi.fn(
      () =>
        new Promise<typeof quote>((resolve) => {
          setTimeout(() => resolve(quote), 10);
        }),
    );
    render(
      <Harness onSend={onSend} onResolveMessageLink={onResolveMessageLink} />,
    );

    const editor = await screen.findByRole("textbox");
    await act(async () => {
      editor.focus();
      editor.innerHTML = "see this ";
      fireEvent.input(editor);
    });
    await pasteAndAwaitQuote(editor);

    await waitFor(() => {
      expect(editor.textContent ?? "").not.toContain("/chat/rooms/");
    });
    expect(editor.textContent).toContain("see this");
  });

  it("puts the link back as plain text when the quote is removed", async () => {
    const onSend = vi.fn().mockResolvedValue({ ok: true });
    render(
      <Harness
        onSend={onSend}
        onResolveMessageLink={vi.fn().mockResolvedValue(quote)}
      />,
    );

    const editor = await screen.findByRole("textbox");
    editor.focus();
    await pasteAndAwaitQuote(editor);
    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));

    await waitFor(() => {
      expect(editor.textContent).toContain(link);
    });
    expect(screen.queryByText("Earlier point about launch risk")).toBeNull();

    fireEvent.submit(editor.closest("form")!);
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(onSend.mock.calls[0]?.[0].content).toContain(link);
    expect(onSend.mock.calls[0]?.[0].quote).toBeUndefined();
  });

  it("leaves a pasted link alone while another quote is pending", async () => {
    const onResolveMessageLink = vi.fn().mockResolvedValue(quote);
    render(
      <Harness onSend={vi.fn()} onResolveMessageLink={onResolveMessageLink} />,
    );

    const editor = await screen.findByRole("textbox");
    editor.focus();
    await pasteAndAwaitQuote(editor);

    pasteText(
      editor,
      `${window.location.origin}/chat/rooms/room-source?message=msg-2`,
    );

    await waitFor(() => {
      expect(editor.textContent).toContain("message=msg-2");
    });
    expect(onResolveMessageLink).toHaveBeenCalledTimes(1);
  });

  it("restores the text and the quote when the send fails", async () => {
    const onSend = vi.fn().mockResolvedValue({ ok: false });
    render(
      <Harness
        onSend={onSend}
        onResolveMessageLink={vi.fn().mockResolvedValue(quote)}
      />,
    );

    const editor = await screen.findByRole("textbox");
    editor.focus();
    await pasteAndAwaitQuote(editor);
    await act(async () => {
      editor.innerHTML = "see this";
      fireEvent.input(editor);
    });
    fireEvent.submit(editor.closest("form")!);

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(editor.textContent).toContain("see this");
    });
    expect(screen.getByText("Earlier point about launch risk")).toBeTruthy();

    // The restored quote still came from a paste: removing it gives the link back.
    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));
    await waitFor(() => {
      expect(editor.textContent).toContain(link);
    });
  });

  it("leaves the link alone once it was edited out before the quote resolved", async () => {
    let resolveQuote: (value: typeof quote) => void = () => {};
    const onResolveMessageLink = vi.fn(
      () =>
        new Promise<typeof quote>((resolve) => {
          resolveQuote = resolve;
        }),
    );
    render(
      <Harness onSend={vi.fn()} onResolveMessageLink={onResolveMessageLink} />,
    );

    const editor = await screen.findByRole("textbox");
    editor.focus();
    pasteText(editor, link);
    await act(async () => {
      editor.innerHTML = "never mind";
      fireEvent.input(editor);
    });
    await act(async () => {
      resolveQuote(quote);
    });

    expect(screen.queryByText("Earlier point about launch risk")).toBeNull();
    expect(editor.textContent).toBe("never mind");
  });

  it("does not quote into another room or thread the sender moved to", async () => {
    let resolveQuote: (value: typeof quote) => void = () => {};
    const props = {
      onSend: vi.fn(),
      onResolveMessageLink: vi.fn(
        () =>
          new Promise<typeof quote>((resolve) => {
            resolveQuote = resolve;
          }),
      ),
    };
    const { rerender } = render(<Harness {...props} />);

    const editor = await screen.findByRole("textbox");
    editor.focus();
    pasteText(editor, link);
    rerender(<Harness {...props} draftKey={composeDraftKey.room("other")} />);
    await act(async () => {
      resolveQuote(quote);
    });

    expect(screen.queryByText("Earlier point about launch risk")).toBeNull();
  });

  it("keeps the plain link when it cannot become a quote", async () => {
    const onResolveMessageLink = vi.fn().mockResolvedValue(null);
    render(
      <Harness onSend={vi.fn()} onResolveMessageLink={onResolveMessageLink} />,
    );

    const editor = await screen.findByRole("textbox");
    editor.focus();
    pasteText(editor, link);

    await waitFor(() => {
      expect(onResolveMessageLink).toHaveBeenCalledTimes(1);
    });
    expect(editor.textContent).toContain(link);
  });

  it("does not resolve pasted text that is not exactly one Message link", async () => {
    const onResolveMessageLink = vi.fn();
    render(
      <Harness onSend={vi.fn()} onResolveMessageLink={onResolveMessageLink} />,
    );

    const editor = await screen.findByRole("textbox");
    editor.focus();
    pasteText(editor, `look at ${link}`);
    pasteText(editor, "https://example.com/chat/rooms/r?message=m");

    expect(onResolveMessageLink).not.toHaveBeenCalled();
  });
});

describe("RoomSessionComposer addMention", () => {
  it("puts the mention before the draft and sends it as a mention", async () => {
    const BOT = "01a2262c-0000-7000-8000-000000000001";
    const onSend = vi.fn().mockResolvedValue({ ok: true });
    const ref = createRef<RoomSessionComposerHandle>();
    render(
      <RoomSessionComposer
        ref={ref}
        roomId="room-mention"
        draftKey={composeDraftKey.room("room-mention")}
        mentions={{
          [BOT]: { value: "Studio Helper", slug: "studio-helper" },
        }}
        placeholder="Message"
        pendingQuote={null}
        isSending={false}
        showMentionShortcut
        onSend={onSend}
      />,
    );
    const editor = await screen.findByRole("textbox");

    act(() => ref.current?.addMention(`@${BOT}:studio-helper`));

    await waitFor(() => {
      expect(editor.textContent).toContain("Studio Helper");
    });
    expect(editor.textContent).not.toContain(BOT);
    fireEvent.submit(editor.closest("form")!);
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith(
        expect.objectContaining({ mentionedIds: [BOT] }),
      );
    });
  });
  it("has the chip and the caret after it as soon as it returns", async () => {
    const BOT = "01a2262c-0000-7000-8000-000000000001";
    const ref = createRef<RoomSessionComposerHandle>();
    render(
      <RoomSessionComposer
        ref={ref}
        roomId="room-caret"
        draftKey={composeDraftKey.room("room-caret")}
        mentions={{
          [BOT]: { value: "Studio Helper", slug: "studio-helper" },
        }}
        placeholder="Message"
        pendingQuote={null}
        isSending={false}
        showMentionShortcut
        onSend={vi.fn()}
      />,
    );
    const editor = await screen.findByRole("textbox");

    // No waiting: a key pressed right after the click must land after the chip.
    act(() => {
      ref.current?.addMention(`@${BOT}:studio-helper`);
      expect(editor.textContent).toContain("Studio Helper");
      expect(document.activeElement).toBe(editor);
      const caret = window.getSelection()!.getRangeAt(0);
      expect(caret.startContainer).toBe(editor);
      expect(caret.startOffset).toBe(editor.childNodes.length);
    });
  });
});
