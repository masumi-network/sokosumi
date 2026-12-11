import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { render } from "@testing-library/react";
import { type ReactNode, type Ref, useImperativeHandle } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));

import type { MentionRecordEntry } from "@/components/ui/mention-textarea-utils";
import { RoomComposer } from "../room-composer";
import type { RoomMentionParticipant } from "../room-helpers";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({
    dateTime: () => "",
  }),
}));

vi.mock("@/components/chat/composer-wysiwyg-editor", () => ({
  ComposerWysiwygEditor: ({
    ref,
  }: {
    ref?: Ref<{
      focus: () => void;
      insertText: (text: string) => void;
      openMentions: () => void;
      applyFormat: () => void;
      insertLink: () => void;
      getSelectedPlainText: () => string;
    }>;
  }) => {
    useImperativeHandle(ref, () => ({
      focus: () => undefined,
      insertText: () => undefined,
      openMentions: () => undefined,
      applyFormat: () => undefined,
      insertLink: () => undefined,
      getSelectedPlainText: () => "",
      flushTrailingEmoticon: () => undefined,
    }));
    return <div role="textbox" />;
  },
}));

vi.mock("@/components/chat/room-message-composer", () => ({
  ROOM_COMPOSER_TEXTAREA_CLASSNAME: "",
  ROOM_COMPOSER_TOOL_BUTTON_CLASSNAME: "",
  RoomComposerEmojiPicker: () => null,
  RoomMessageComposer: ({ aboveEditor }: { aboveEditor?: ReactNode }) => (
    <div>{aboveEditor}</div>
  ),
}));

vi.mock("@/components/chat/composer-format-toolbar", () => ({
  ComposerFormatToolbar: () => null,
}));

vi.mock("@/components/chat/composer-add-link-dialog", () => ({
  ComposerAddLinkDialog: () => null,
}));

// DriveFilePicker calls useSession; the real session atom's unmount timer
// can fire after happy-dom tears down `window`.
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: null }),
}));

const coworkerMention: MentionRecordEntry<RoomMentionParticipant> = {
  value: "Elena",
  slug: "elena",
  data: {
    kind: "coworker",
    id: "cow_1",
    name: "Elena",
    slug: "elena",
    image: null,
  },
};

describe("RoomComposer quote preview mentions", () => {
  beforeAll(nextDynamicLoaded);

  it("keeps sent mention Direct chips when the picker catalog is hidden", () => {
    const { container } = render(
      <RoomComposer
        value=""
        onValueChange={() => undefined}
        mentions={{ cow_1: coworkerMention }}
        placeholder="Message"
        attachments={[]}
        onAttachmentsChange={() => undefined}
        onSubmit={(event) => event.preventDefault()}
        isSending={false}
        sendDisabled={false}
        showMentionShortcut={false}
        allowAttachments={false}
        pendingQuote={{
          messageId: "msg-1",
          authorName: "Ada",
          snippet: "@cow_1:elena please look",
          attachments: [],
        }}
        onClearPendingQuote={() => undefined}
        canOpenHumanDirect
      />,
    );

    const chip = container.querySelector(
      '[data-direct-kind="coworker"][data-direct-id="cow_1"]',
    );
    expect(chip).not.toBeNull();
    expect(chip).toHaveTextContent("@Elena");
  });

  it("chips a roster User mention omitted from the picker catalog", () => {
    const { container } = render(
      <RoomComposer
        value=""
        onValueChange={() => undefined}
        mentions={{}}
        usersById={
          new Map([["b0user", { id: "b0user", name: "Andreas Osberghaus" }]])
        }
        placeholder="Message"
        attachments={[]}
        onAttachmentsChange={() => undefined}
        onSubmit={(event) => event.preventDefault()}
        isSending={false}
        sendDisabled={false}
        pendingQuote={{
          messageId: "msg-1",
          authorName: "Yves Bollinger",
          snippet: "@b0user:andreas-osberghaus please look",
          attachments: [],
        }}
        onClearPendingQuote={() => undefined}
      />,
    );

    const chip = container.querySelector(
      '[data-direct-kind="human"][data-direct-id="b0user"]',
    );
    expect(chip).not.toBeNull();
    expect(chip).toHaveTextContent("@Andreas Osberghaus");
    expect(container.textContent).not.toContain("@b0user:andreas-osberghaus");
  });

  it("previews every attachment of the quoted message", () => {
    const { container } = render(
      <RoomComposer
        value=""
        onValueChange={() => undefined}
        mentions={{}}
        placeholder="Message"
        attachments={[]}
        onAttachmentsChange={() => undefined}
        onSubmit={(event) => event.preventDefault()}
        isSending={false}
        sendDisabled={false}
        pendingQuote={{
          messageId: "msg-1",
          authorName: "Ada",
          snippet: "",
          attachments: ["a", "b"].map((name) => ({
            fileName: `${name}.png`,
            url: `https://blob.example/${name}.png`,
            mediaKind: "image" as const,
          })),
        }}
        onClearPendingQuote={() => undefined}
      />,
    );

    const images = container.querySelectorAll('[role="status"] img');
    expect([...images].map((img) => img.getAttribute("src"))).toEqual([
      "https://blob.example/a.png",
      "https://blob.example/b.png",
    ]);
  });
});
