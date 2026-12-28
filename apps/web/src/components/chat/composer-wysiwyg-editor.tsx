"use client";

import { channelLinkInsertText } from "@sokosumi/utils";
import { Hash } from "lucide-react";
import type { ClipboardEvent, ReactNode, Ref } from "react";
import {
  useCallback,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";

import {
  type ComposerChannelOption,
  type ComposerSuggestion,
  resolveComposerSuggestion,
} from "@/components/chat/composer-suggestions";
import { ROOM_COMPOSER_EDITOR_PLACEHOLDER_CLASSNAME } from "@/components/chat/room-message-composer";
import {
  createChannelLinkSpan,
  createMentionSpan,
  filterNormalizedMentions,
  findPositionForOffset,
  getActiveChannelTrigger,
  getActiveEmojiTrigger,
  getActiveTrigger,
  getCaretOffset,
  getSuggestionPopupFixedStyle,
  isWhitespaceChar,
  MENTION_CLASSNAME,
  type MentionRecordEntry,
  type MentionSuggestionGroup,
  type NormalizedMention,
  serializeEditor,
  serializeEditorText,
  setCaretAfterNode,
  shouldAppendTrailingSpace,
  UNKNOWN_MENTION_CLASSNAME,
  VIEWPORT_PADDING_PX,
} from "@/components/ui/mention-textarea-utils";
import { useComposerActiveFormatsPublish } from "@/hooks/effects/use-composer-active-formats-publish";
import { useComposerBlurTimeoutCleanup } from "@/hooks/effects/use-composer-blur-timeout-cleanup";
import { useComposerExternalValueSync } from "@/hooks/effects/use-composer-external-value-sync";
import { useComposerSuggestionPopupPosition } from "@/hooks/effects/use-composer-suggestion-popup-position";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { useScrollIntoViewWhen } from "@/hooks/effects/use-scroll-into-view-when";
import { cn } from "@/lib/utils";
import {
  type ComposerActiveFormats,
  type ComposerFormatCommand,
  getComposerActiveFormats,
} from "@/lib/utils/composer-active-formats";
import { matchEmoticonClosedAtBoundary } from "@/lib/utils/composer-emoticons";
import { htmlToMarkdown } from "@/lib/utils/composer-markdown-dom";
import {
  composerPastedHtmlToPlainText,
  stripComposerInlineTextColors,
} from "@/lib/utils/composer-paste-sanitize";
import { tryExitComposerInlineFormatOnArrow } from "@/lib/utils/composer-wysiwyg-arrow-exit";
import {
  toggleComposerBlockquote,
  tryExitComposerBlockquoteOnEmptyLine,
} from "@/lib/utils/composer-wysiwyg-blockquote";
import { toggleComposerCodeBlock } from "@/lib/utils/composer-wysiwyg-code-block";
import { toggleComposerInlineCode } from "@/lib/utils/composer-wysiwyg-code-format";
import {
  replaceComposerTextRange,
  scrollComposerCaretIntoView,
} from "@/lib/utils/composer-wysiwyg-dom";
import {
  resolveComposerEnterAction,
  tryApplyComposerInputRuleAtCaret,
} from "@/lib/utils/composer-wysiwyg-input-rules";
import { devicePrefersHover } from "@/lib/utils/device-prefers-hover";
import {
  type EmojiShortcodeMatch,
  matchExactEmojiShortcodeClosed,
} from "@/lib/utils/emoji-shortcodes";
import { normalizeUrl } from "@/lib/utils/markdown-editor-utils";
import { slugifyMentionValue } from "@/lib/utils/mention-parser";

type SuggestionUiState =
  | { open: false }
  | {
      open: true;
      suggestion: ComposerSuggestion;
      activeIndex: number;
    };

export interface ComposerWysiwygEditorHandle {
  focus: () => void;
  focusAtEnd: () => void;
  insertText: (text: string) => void;
  /** Add `text` after the whole draft, with a space after a word. */
  appendText: (text: string) => void;
  /** Remove the last occurrence of `text`; false when it is not in the editor. */
  removeLastText: (text: string) => boolean;
  openMentions: () => void;
  applyFormat: (command: ComposerFormatCommand) => void;
  insertLink: (text: string, url: string) => void;
  getSelectedPlainText: () => string;
  getMarkdown: () => string;
  /** Flush bare trailing emoticons before submit when Send skips blur. */
  flushTrailingEmoticon: () => void;
}

interface ComposerWysiwygEditorProps<TData = unknown> {
  ref?: Ref<ComposerWysiwygEditorHandle>;
  id?: string;
  value: string;
  onChange: (value: string) => void;
  mentions?: Record<string, MentionRecordEntry<TData>>;
  /**
   * Extra id/slug → display name for hydrating persist tokens (includes you).
   * Does not appear in the `@` picker.
   */
  mentionDisplayByKey?: ReadonlyMap<string, string>;
  mentionDisplayBySlug?: ReadonlyMap<string, string>;
  /** Membership-visible Channels for the `#` picker. */
  channels?: readonly ComposerChannelOption[];
  placeholder?: string;
  className?: string;
  onSubmitShortcut?: () => void;
  /** Called when Escape is pressed and the suggestion popup is closed. */
  onEscape?: () => void;
  /** Called after blur, once suggestion clicks have been ruled out. */
  onBlur?: () => void;
  disabled?: boolean;
  ariaLabel?: string;
  onLinkShortcut?: () => void;
  onActiveFormatsChange?: (formats: ComposerActiveFormats) => void;
  renderMentionItem?: (
    mention: NormalizedMention<TData>,
    isActive: boolean,
  ) => ReactNode;
  /** When set, mention popup renders section headers; keyboard uses flat items only. */
  groupMentions?: (
    filtered: NormalizedMention<TData>[],
  ) => MentionSuggestionGroup<TData>[];
}

const EMPTY_COMPOSER_CHANNELS: readonly ComposerChannelOption[] = [];

const EDITOR_PROSE_CLASSNAME = cn(
  "markdown-compose-surface",
  "[&_em]:italic [&_i]:italic [&_strong]:font-bold [&_b]:font-bold",
  "[&_u]:underline [&_s]:line-through [&_strike]:line-through [&_del]:line-through",
  "[&_code]:bg-muted [&_code]:rounded [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs",
  "[&_pre]:app-scrollbar [&_pre]:bg-muted [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:p-2 [&_pre]:whitespace-pre",
  "[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-xs",
  "[&_a]:text-foreground [&_a]:underline",
  "[&_blockquote]:border-input [&_blockquote]:text-muted-foreground [&_blockquote]:border-l-2 [&_blockquote]:pl-3",
  "[&_li]:ml-4 [&_ol>li]:list-decimal [&_ul>li]:list-disc",
  "[&_span[data-mention-key]]:text-foreground [&_span[data-mention-key]]:cursor-pointer [&_span[data-mention-key]]:font-semibold [&_span[data-mention-key]]:hover:underline",
  "[&_span[data-channel-label]]:text-foreground [&_span[data-channel-label]]:cursor-pointer [&_span[data-channel-label]]:font-semibold [&_span[data-channel-label]]:hover:underline",
);

function restoreCaretAtOffset(root: HTMLElement, offset: number): void {
  const selection = window.getSelection();
  if (!selection) return;
  const position = findPositionForOffset(root, offset);
  const range = document.createRange();
  range.setStart(position.node, position.offset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function insertLineBreak(editor: HTMLElement): void {
  editor.focus();
  let didInsert = false;
  try {
    didInsert = document.execCommand("insertLineBreak");
  } catch {
    didInsert = false;
  }
  if (!didInsert) {
    try {
      didInsert = document.execCommand("insertHTML", false, "<br>");
    } catch {
      didInsert = false;
    }
  }
  if (!didInsert) {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const br = document.createElement("br");
      range.insertNode(br);
      range.setStartAfter(br);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }
}

export function ComposerWysiwygEditor<TData = unknown>({
  ref,
  id,
  value,
  onChange,
  mentions = {},
  mentionDisplayByKey,
  mentionDisplayBySlug,
  channels = EMPTY_COMPOSER_CHANNELS,
  placeholder = "",
  className,
  onSubmitShortcut,
  onEscape,
  onBlur,
  disabled = false,
  ariaLabel,
  onLinkShortcut,
  onActiveFormatsChange,
  renderMentionItem,
  groupMentions,
}: ComposerWysiwygEditorProps<TData>) {
  const editorRef = useRef<HTMLDivElement>(null);
  const [editorElement, setEditorElement] = useState<HTMLDivElement | null>(
    null,
  );
  const setEditorNode = useCallback((node: HTMLDivElement | null) => {
    editorRef.current = node;
    setEditorElement(node);
  }, []);
  const listboxId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const isSelectingRef = useRef(false);
  const isInternalChange = useRef(false);
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualMentionOpenRef = useRef(false);
  const savedCaretOffsetRef = useRef<number | null>(null);
  const savedSelectionRangeRef = useRef<Range | null>(null);
  const onActiveFormatsChangeRef = useLatestRef(onActiveFormatsChange);
  const [suggestionUi, setSuggestionUi] = useState<SuggestionUiState>({
    open: false,
  });

  const normalizedMentions = useMemo(() => {
    const entries = Object.entries(mentions);
    const normalized: NormalizedMention<TData>[] = [];

    for (const [key, mention] of entries) {
      if (!mention.value) continue;
      const slug = mention.slug ?? slugifyMentionValue(mention.value);
      normalized.push({
        key,
        value: mention.value,
        slug,
        searchText: mention.searchText,
        data: mention.data,
      });
    }

    return normalized;
  }, [mentions]);

  const keyToValue = useMemo(() => {
    const map = new Map<string, string>();
    for (const mention of normalizedMentions) {
      map.set(mention.key, mention.value);
    }
    return map;
  }, [normalizedMentions]);

  const slugToValue = useMemo(() => {
    const map = new Map<string, string>();
    for (const mention of normalizedMentions) {
      if (mention.slug) map.set(mention.slug, mention.value);
    }
    return map;
  }, [normalizedMentions]);

  const resolveMentionDisplay = useCallback(
    (mentionKey: string, mentionSlug: string) => {
      const displayName =
        mentionDisplayByKey?.get(mentionKey) ??
        keyToValue.get(mentionKey) ??
        mentionDisplayBySlug?.get(mentionSlug) ??
        slugToValue.get(mentionSlug) ??
        mentionDisplayBySlug?.get(slugifyMentionValue(mentionKey)) ??
        slugToValue.get(slugifyMentionValue(mentionKey));

      if (displayName) {
        return { displayName, isKnown: true };
      }

      return { displayName: mentionSlug, isKnown: false };
    },
    [keyToValue, mentionDisplayByKey, mentionDisplayBySlug, slugToValue],
  );

  const mentionQuery =
    suggestionUi.open && suggestionUi.suggestion.kind === "mention"
      ? suggestionUi.suggestion.query
      : null;

  const filteredMentions = useMemo(() => {
    if (mentionQuery === null) return [];
    return filterNormalizedMentions(normalizedMentions, mentionQuery);
  }, [mentionQuery, normalizedMentions]);

  const mentionGroups = useMemo(() => {
    if (!groupMentions || mentionQuery === null) return null;
    return groupMentions(filteredMentions);
  }, [filteredMentions, groupMentions, mentionQuery]);

  const selectableMentions = useMemo(() => {
    if (mentionGroups) {
      return mentionGroups.flatMap((group) => group.items);
    }
    return filteredMentions;
  }, [filteredMentions, mentionGroups]);

  const emojiMatches =
    suggestionUi.open && suggestionUi.suggestion.kind === "emoji"
      ? suggestionUi.suggestion.matches
      : [];

  const channelMatches =
    suggestionUi.open && suggestionUi.suggestion.kind === "channel"
      ? suggestionUi.suggestion.matches
      : [];

  const activeIndex = suggestionUi.open ? suggestionUi.activeIndex : 0;
  const suggestionKind = suggestionUi.open
    ? suggestionUi.suggestion.kind
    : null;
  const isOpen = suggestionUi.open;
  const { position: triggerPosition, place: placeSuggestionPopup } =
    useComposerSuggestionPopupPosition(editorElement, isOpen, suggestionKind);
  const visibleSuggestionCount =
    suggestionKind === "emoji"
      ? emojiMatches.length
      : suggestionKind === "channel"
        ? channelMatches.length
        : selectableMentions.length;

  const openSuggestions = useCallback(
    ({
      editor,
      suggestion,
      nextActiveIndex = 0,
    }: {
      editor: HTMLElement;
      suggestion: ComposerSuggestion;
      nextActiveIndex?: number;
    }) => {
      placeSuggestionPopup(editor, suggestion.kind);
      setSuggestionUi({
        open: true,
        suggestion,
        activeIndex: nextActiveIndex,
      });
    },
    [placeSuggestionPopup],
  );

  const closeSuggestions = useCallback(() => {
    setSuggestionUi({ open: false });
    manualMentionOpenRef.current = false;
  }, []);

  const syncFromEditor = useCallback(() => {
    if (!editorRef.current) {
      return { markdown: "", text: "", caret: 0 };
    }

    const markdown = htmlToMarkdown(editorRef.current);
    const { text, caret } = serializeEditor(editorRef.current);
    onChange(markdown);
    return { markdown, text, caret };
  }, [onChange]);

  const publishActiveFormats = useCallback(() => {
    const notify = onActiveFormatsChangeRef.current;
    if (!notify) return;
    notify(getComposerActiveFormats(editorRef.current));
  }, [onActiveFormatsChangeRef]);

  useComposerExternalValueSync({
    editorRef,
    isInternalChange,
    value,
    channels,
    resolveMentionDisplay,
  });

  const handleInput = useCallback(() => {
    if (!editorRef.current) return;

    try {
      // Drop clipboard/typing colors before markdown sync; they stick in the DOM
      // while React state stays color-free until remount (hard refresh).
      stripComposerInlineTextColors(editorRef.current);
      tryApplyComposerInputRuleAtCaret(editorRef.current);

      isInternalChange.current = true;
      const { text, caret } = syncFromEditor();
      publishActiveFormats();

      const exactEmoji = matchExactEmojiShortcodeClosed(text, caret);
      if (exactEmoji) {
        const nextChar = text[exactEmoji.end];
        const insert = shouldAppendTrailingSpace(nextChar)
          ? `${exactEmoji.emoji} `
          : exactEmoji.emoji;
        if (
          replaceComposerTextRange(
            editorRef.current,
            exactEmoji.triggerStart,
            exactEmoji.end,
            insert,
          )
        ) {
          isInternalChange.current = true;
          syncFromEditor();
          closeSuggestions();
          return;
        }
      }

      // Emoticon live convert: include the closing boundary (space/punct) in the
      // replace so caret lands after it — otherwise typing glues to the emoji and
      // the user needs a second space for the next word.
      // Converts only at the caret boundary (not a full-document scan); paste of
      // multiple mid-string emoticons still converts on send via remark-emoji.
      const emoticonMatch = matchEmoticonClosedAtBoundary(text, caret);
      if (emoticonMatch && editorRef.current) {
        const boundarySuffix = text.slice(emoticonMatch.end, caret);
        const deleteEnd = emoticonMatch.end + boundarySuffix.length;
        if (
          replaceComposerTextRange(
            editorRef.current,
            emoticonMatch.start,
            deleteEnd,
            `${emoticonMatch.emoji}${boundarySuffix}`,
          )
        ) {
          // Live path: no flushSync — next keystroke/blur/submit sees state.
          // flushSync reserved for tryFlushTrailingEmoticon (same-tick submit).
          isInternalChange.current = true;
          syncFromEditor();
          closeSuggestions();
          return;
        }
      }

      if (manualMentionOpenRef.current && normalizedMentions.length > 0) {
        openSuggestions({
          editor: editorRef.current,
          suggestion: {
            kind: "mention",
            query: "",
            triggerStart: caret,
          },
          nextActiveIndex: 0,
        });
        return;
      }

      const suggestion = resolveComposerSuggestion(text, caret, {
        mentionsAvailable: normalizedMentions.length > 0,
        channels,
      });

      if (suggestion) {
        openSuggestions({
          editor: editorRef.current,
          suggestion,
          nextActiveIndex: 0,
        });
        return;
      }

      closeSuggestions();
    } finally {
      if (editorRef.current) {
        scrollComposerCaretIntoView(editorRef.current);
      }
    }
  }, [
    channels,
    closeSuggestions,
    normalizedMentions.length,
    openSuggestions,
    publishActiveFormats,
    syncFromEditor,
  ]);

  const insertMention = useCallback(
    (mention: NormalizedMention<TData>) => {
      const editor = editorRef.current;
      if (!editor) return;

      // Listbox clicks leave the selection outside the editor. Always resolve
      // insert offsets from editor text, never from window.getSelection().
      editor.focus();
      const savedOffset = savedCaretOffsetRef.current;
      if (savedOffset != null) {
        restoreCaretAtOffset(editor, savedOffset);
      } else if (getCaretOffset(editor) == null) {
        restoreCaretAtOffset(editor, serializeEditorText(editor).length);
      }

      let { text, caret } = serializeEditor(editor);
      const trigger = getActiveTrigger(text, caret);

      let startOffset: number;
      let endOffset: number;
      if (trigger) {
        startOffset = trigger.triggerStart;
        endOffset = caret;
      } else if (manualMentionOpenRef.current) {
        if (caret > 0 && !isWhitespaceChar(text[caret - 1] ?? "")) {
          const spacePos = findPositionForOffset(editor, caret);
          const spaceRange = document.createRange();
          spaceRange.setStart(spacePos.node, spacePos.offset);
          spaceRange.collapse(true);
          spaceRange.insertNode(document.createTextNode(" "));
          restoreCaretAtOffset(editor, caret + 1);
          ({ text, caret } = serializeEditor(editor));
        }
        startOffset = caret;
        endOffset = caret;
      } else {
        closeSuggestions();
        return;
      }

      const range = document.createRange();
      const startPos = findPositionForOffset(editor, startOffset);
      const endPos = findPositionForOffset(editor, endOffset);
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
      range.deleteContents();

      const nextChar = text[endOffset];
      const { displayName, isKnown } = resolveMentionDisplay(
        mention.key,
        mention.slug,
      );
      const mentionSpan = createMentionSpan(
        mention.key,
        mention.slug,
        displayName,
        isKnown,
        {
          mentionClassName: MENTION_CLASSNAME,
          unknownMentionClassName: UNKNOWN_MENTION_CLASSNAME,
        },
      );

      range.insertNode(mentionSpan);
      let caretNode: Node = mentionSpan;
      if (shouldAppendTrailingSpace(nextChar)) {
        const spaceNode = document.createTextNode(" ");
        mentionSpan.after(spaceNode);
        caretNode = spaceNode;
      }

      setCaretAfterNode(editor, caretNode);
      const nextOffset = getCaretOffset(editor);
      savedCaretOffsetRef.current = nextOffset;
      isInternalChange.current = true;
      syncFromEditor();
      closeSuggestions();
      editor.focus();
    },
    [closeSuggestions, resolveMentionDisplay, syncFromEditor],
  );

  const insertEmojiShortcode = useCallback(
    (match: EmojiShortcodeMatch) => {
      const editor = editorRef.current;
      if (!editor) return;

      editor.focus();
      const savedOffset = savedCaretOffsetRef.current;
      if (savedOffset != null) {
        restoreCaretAtOffset(editor, savedOffset);
      } else if (getCaretOffset(editor) == null) {
        restoreCaretAtOffset(editor, serializeEditorText(editor).length);
      }

      const { text, caret } = serializeEditor(editor);
      const trigger = getActiveEmojiTrigger(text, caret);
      if (!trigger) {
        closeSuggestions();
        return;
      }

      const startPos = findPositionForOffset(editor, trigger.triggerStart);
      const endPos = findPositionForOffset(editor, caret);
      const range = document.createRange();
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
      range.deleteContents();

      const nextChar = text[caret];
      const insert = shouldAppendTrailingSpace(nextChar)
        ? `${match.emoji} `
        : match.emoji;
      const textNode = document.createTextNode(insert);
      range.insertNode(textNode);
      setCaretAfterNode(editor, textNode);
      savedCaretOffsetRef.current = getCaretOffset(editor);
      isInternalChange.current = true;
      syncFromEditor();
      closeSuggestions();
      editor.focus();
    },
    [closeSuggestions, syncFromEditor],
  );

  const insertChannelLink = useCallback(
    (channel: ComposerChannelOption) => {
      const editor = editorRef.current;
      if (!editor) return;

      editor.focus();
      const savedOffset = savedCaretOffsetRef.current;
      if (savedOffset != null) {
        restoreCaretAtOffset(editor, savedOffset);
      } else if (getCaretOffset(editor) == null) {
        restoreCaretAtOffset(editor, serializeEditorText(editor).length);
      }

      const { text, caret } = serializeEditor(editor);
      const trigger = getActiveChannelTrigger(text, caret);
      if (!trigger) {
        closeSuggestions();
        return;
      }

      const startPos = findPositionForOffset(editor, trigger.triggerStart);
      const endPos = findPositionForOffset(editor, caret);
      const range = document.createRange();
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
      range.deleteContents();

      const nextChar = text[caret];
      const token = channelLinkInsertText(channel, channels);
      const label = token.startsWith("#") ? token.slice(1) : token;
      const channelSpan = createChannelLinkSpan(label, {
        className: MENTION_CLASSNAME,
      });
      range.insertNode(channelSpan);
      let caretNode: Node = channelSpan;
      if (shouldAppendTrailingSpace(nextChar)) {
        const spaceNode = document.createTextNode(" ");
        channelSpan.after(spaceNode);
        caretNode = spaceNode;
      }
      setCaretAfterNode(editor, caretNode);
      savedCaretOffsetRef.current = getCaretOffset(editor);
      isInternalChange.current = true;
      syncFromEditor();
      closeSuggestions();
      editor.focus();
    },
    [channels, closeSuggestions, syncFromEditor],
  );

  const execCommand = useCallback(
    (command: string, commandValue?: string) => {
      editorRef.current?.focus();
      document.execCommand(command, false, commandValue);
      handleInput();
      // queryCommandState for typing style can settle after the command;
      // refresh toolbar pressed state on the next frame.
      requestAnimationFrame(() => {
        publishActiveFormats();
      });
    },
    [handleInput, publishActiveFormats],
  );

  const insertText = useCallback(
    (text: string) => {
      const editor = editorRef.current;
      if (!editor) return;

      const offset = savedCaretOffsetRef.current;
      editor.focus();
      if (offset != null) {
        restoreCaretAtOffset(editor, offset);
      } else {
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(editor);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }

      let didInsert = false;
      try {
        didInsert = document.execCommand("insertText", false, text);
      } catch {
        didInsert = false;
      }

      if (!didInsert) {
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
          const range = selection.getRangeAt(0);
          range.deleteContents();
          range.insertNode(document.createTextNode(text));
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        } else {
          editor.appendChild(document.createTextNode(text));
        }
      }

      const nextOffset = getCaretOffset(editor);
      savedCaretOffsetRef.current =
        nextOffset ?? (offset != null ? offset + text.length : null);

      handleInput();
    },
    [handleInput],
  );

  const appendText = useCallback(
    (text: string) => {
      const editor = editorRef.current;
      if (!editor) return;
      const draft = serializeEditorText(editor);
      // No saved caret: insertText puts the caret at the end.
      savedCaretOffsetRef.current = null;
      insertText(draft.length === 0 || /\s$/.test(draft) ? text : ` ${text}`);
    },
    [insertText],
  );

  const removeLastText = useCallback(
    (text: string) => {
      const editor = editorRef.current;
      if (!editor || text.length === 0) return false;
      const start = serializeEditorText(editor).lastIndexOf(text);
      if (
        start < 0 ||
        !replaceComposerTextRange(editor, start, start + text.length, "")
      ) {
        return false;
      }
      savedCaretOffsetRef.current = getCaretOffset(editor);
      handleInput();
      return true;
    },
    [handleInput],
  );

  const insertLink = useCallback(
    (label: string, url: string) => {
      const normalizedUrl = normalizeUrl(url);
      const editor = editorRef.current;
      if (!normalizedUrl || !editor) return;

      editor.focus();
      const selection = window.getSelection();
      const currentRange =
        selection &&
        selection.rangeCount > 0 &&
        editor.contains(selection.getRangeAt(0).commonAncestorContainer)
          ? selection.getRangeAt(0)
          : null;

      if (!currentRange && selection) {
        const savedRange = savedSelectionRangeRef.current;
        if (
          savedRange &&
          savedRange.startContainer.isConnected &&
          savedRange.endContainer.isConnected &&
          editor.contains(savedRange.startContainer) &&
          editor.contains(savedRange.endContainer)
        ) {
          selection.removeAllRanges();
          selection.addRange(savedRange.cloneRange());
        } else if (savedCaretOffsetRef.current != null) {
          restoreCaretAtOffset(editor, savedCaretOffsetRef.current);
        } else {
          restoreCaretAtOffset(editor, serializeEditorText(editor).length);
        }
      }

      const activeRange =
        selection &&
        selection.rangeCount > 0 &&
        editor.contains(selection.getRangeAt(0).commonAncestorContainer)
          ? selection.getRangeAt(0)
          : null;
      const selectedText = activeRange ? (selection?.toString() ?? "") : "";
      if (
        selectedText.trim().length > 0 &&
        label.trim() === selectedText.trim()
      ) {
        savedSelectionRangeRef.current = null;
        execCommand("createLink", normalizedUrl);
        return;
      }

      const anchor = document.createElement("a");
      anchor.href = normalizedUrl;
      anchor.textContent = label.trim() || normalizedUrl;

      if (activeRange) {
        activeRange.deleteContents();
        activeRange.insertNode(anchor);
      } else {
        editor.appendChild(anchor);
      }
      setCaretAfterNode(editor, anchor);
      savedCaretOffsetRef.current = getCaretOffset(editor);
      savedSelectionRangeRef.current = null;
      handleInput();
    },
    [execCommand, handleInput],
  );

  const applyFormat = useCallback(
    (command: ComposerFormatCommand) => {
      switch (command) {
        case "bold":
          execCommand("bold");
          return;
        case "italic":
          execCommand("italic");
          return;
        case "underline":
          execCommand("underline");
          return;
        case "strikethrough":
          execCommand("strikeThrough");
          return;
        case "code": {
          if (!editorRef.current) return;
          editorRef.current.focus();
          toggleComposerInlineCode(editorRef.current);
          handleInput();
          requestAnimationFrame(() => {
            publishActiveFormats();
          });
          return;
        }
        case "codeBlock": {
          if (!editorRef.current) return;
          editorRef.current.focus();
          toggleComposerCodeBlock(editorRef.current);
          handleInput();
          requestAnimationFrame(() => {
            publishActiveFormats();
          });
          return;
        }
        case "quote": {
          if (!editorRef.current) return;
          editorRef.current.focus();
          toggleComposerBlockquote(editorRef.current);
          handleInput();
          requestAnimationFrame(() => {
            publishActiveFormats();
          });
          return;
        }
        case "bulletList":
          execCommand("insertUnorderedList");
          return;
        case "numberedList":
          execCommand("insertOrderedList");
          return;
        default: {
          const _exhaustive: never = command;
          throw new Error(`Unhandled composer format: ${_exhaustive}`);
        }
      }
    },
    [execCommand, handleInput, publishActiveFormats],
  );

  const openMentions = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    // Toolbar clicks blur the editor first; cancel that close so the picker
    // does not open then immediately dismiss.
    if (blurTimeoutRef.current) {
      clearTimeout(blurTimeoutRef.current);
      blurTimeoutRef.current = null;
    }
    const hadEditorSelection = getCaretOffset(editor) != null;
    editor.focus();
    if (!hadEditorSelection) {
      const saved = savedCaretOffsetRef.current;
      restoreCaretAtOffset(editor, saved ?? serializeEditorText(editor).length);
    }
    const { caret } = serializeEditor(editor);
    savedCaretOffsetRef.current = caret;
    manualMentionOpenRef.current = true;
    openSuggestions({
      editor,
      suggestion: {
        kind: "mention",
        query: "",
        triggerStart: caret,
      },
      nextActiveIndex: 0,
    });
  }, [openSuggestions]);

  const getLiveSuggestionAtCaret = useCallback(() => {
    if (!editorRef.current) return null;
    if (manualMentionOpenRef.current && normalizedMentions.length > 0) {
      return {
        kind: "mention" as const,
        query: "",
        triggerStart: 0,
      };
    }
    const { text, caret } = serializeEditor(editorRef.current);
    return resolveComposerSuggestion(text, caret, {
      mentionsAvailable: normalizedMentions.length > 0,
      channels,
    });
  }, [channels, normalizedMentions.length]);

  const syncSuggestionsWithCaret = useCallback(() => {
    publishActiveFormats();
    if (!suggestionUi.open || !editorRef.current) return;
    if (manualMentionOpenRef.current) return;

    const live = getLiveSuggestionAtCaret();
    if (!live || live.kind !== suggestionKind) {
      closeSuggestions();
      return;
    }

    const listLength =
      live.kind === "emoji" || live.kind === "channel"
        ? live.matches.length
        : filterNormalizedMentions(normalizedMentions, live.query).length;

    if (listLength === 0) {
      closeSuggestions();
      return;
    }

    openSuggestions({
      editor: editorRef.current,
      suggestion: live,
      nextActiveIndex: Math.min(suggestionUi.activeIndex, listLength - 1),
    });
  }, [
    closeSuggestions,
    getLiveSuggestionAtCaret,
    normalizedMentions,
    openSuggestions,
    publishActiveFormats,
    suggestionKind,
    suggestionUi,
  ]);

  const setActiveSuggestionIndex = useCallback(
    (updater: (prev: number) => number) => {
      setSuggestionUi((prev) => {
        if (!prev.open) return prev;
        return { ...prev, activeIndex: updater(prev.activeIndex) };
      });
    },
    [],
  );

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      const clipboard = event.clipboardData;
      if (!clipboard) return;

      const plain = clipboard.getData("text/plain");
      const html = clipboard.getData("text/html");
      // Own any text/html paste so the browser never injects rich clipboard
      // markup. File-only pastes leave both empty and bubble to the drop zone.
      if (!plain && !html) return;

      event.preventDefault();
      // Always paste plain text — never keep rich clipboard HTML (links, bold,
      // colors). Toolbar / markdown input rules still apply after paste.
      const text = plain || (html ? composerPastedHtmlToPlainText(html) : "");
      if (!text) return;

      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();

      let didInsert = false;
      try {
        didInsert = document.execCommand("insertText", false, text);
      } catch {
        didInsert = false;
      }
      if (!didInsert) {
        const selection = window.getSelection();
        const textNode = document.createTextNode(text);
        const range =
          selection && selection.rangeCount > 0
            ? selection.getRangeAt(0)
            : null;
        const rangeInEditor =
          range && editor.contains(range.commonAncestorContainer)
            ? range
            : null;
        if (rangeInEditor && selection) {
          rangeInEditor.deleteContents();
          rangeInEditor.insertNode(textNode);
          rangeInEditor.setStartAfter(textNode);
          rangeInEditor.collapse(true);
          selection.removeAllRanges();
          selection.addRange(rangeInEditor);
        } else {
          editor.appendChild(textNode);
        }
        didInsert = true;
      }

      if (didInsert) {
        handleInput();
      }
    },
    [handleInput],
  );

  const tryFlushTrailingEmoticon = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const { text } = serializeEditor(editor);
    const match = matchEmoticonClosedAtBoundary(text, text.length, {
      flush: true,
    });
    if (!match) return;

    if (
      !replaceComposerTextRange(editor, match.start, match.end, match.emoji)
    ) {
      return;
    }
    // flushSync so parent composerValue updates before requestSubmit/onSubmit.
    flushSync(() => {
      isInternalChange.current = true;
      syncFromEditor();
    });
  }, [syncFromEditor]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;

      const key = event.key.toLowerCase();
      const hasModifier = event.metaKey || event.ctrlKey || event.altKey;
      const isDropdownVisible = isOpen && visibleSuggestionCount > 0;

      // Escape always dismisses while the popup is open, even if caret left the
      // trigger (selectionchange may lag behind the key event).
      if (isOpen && !hasModifier && key === "escape") {
        event.preventDefault();
        closeSuggestions();
        return;
      }

      if (!hasModifier && key === "escape" && onEscape) {
        event.preventDefault();
        onEscape();
        return;
      }

      if (isDropdownVisible && !hasModifier) {
        if (key === "arrowdown") {
          event.preventDefault();
          setActiveSuggestionIndex((prev) =>
            prev + 1 < visibleSuggestionCount ? prev + 1 : 0,
          );
          return;
        }

        if (key === "arrowup") {
          event.preventDefault();
          setActiveSuggestionIndex((prev) =>
            prev - 1 >= 0 ? prev - 1 : visibleSuggestionCount - 1,
          );
          return;
        }

        if (key === "enter" || key === "tab") {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (suggestionKind === "emoji") {
            const match = emojiMatches[activeIndex];
            if (match) insertEmojiShortcode(match);
          } else if (suggestionKind === "channel") {
            const channel = channelMatches[activeIndex];
            if (channel) insertChannelLink(channel);
          } else {
            const mention = selectableMentions[activeIndex];
            if (mention) insertMention(mention);
          }
          return;
        }
      }

      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.nativeEvent.isComposing &&
        event.keyCode !== 229
      ) {
        if (key === "b") {
          event.preventDefault();
          applyFormat("bold");
          return;
        }
        if (key === "i") {
          event.preventDefault();
          applyFormat("italic");
          return;
        }
        if (key === "u") {
          event.preventDefault();
          applyFormat("underline");
          return;
        }
        if (key === "k") {
          event.preventDefault();
          onLinkShortcut?.();
          return;
        }
      }

      if (
        key === "enter" &&
        !event.nativeEvent.isComposing &&
        event.keyCode !== 229
      ) {
        const action = resolveComposerEnterAction({
          shiftKey: event.shiftKey,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          isSuggestionKeyboardActive: isDropdownVisible,
          isTouchDevice: !devicePrefersHover(),
        });

        if (action === "ignore") return;

        event.preventDefault();
        if (isOpen) closeSuggestions();

        if (action === "submit") {
          tryFlushTrailingEmoticon();
          onSubmitShortcut?.();
          return;
        }

        if (editorRef.current) {
          if (tryExitComposerBlockquoteOnEmptyLine(editorRef.current)) {
            handleInput();
            requestAnimationFrame(() => {
              publishActiveFormats();
            });
            return;
          }
          insertLineBreak(editorRef.current);
          handleInput();
        }
      }
    },
    [
      activeIndex,
      applyFormat,
      closeSuggestions,
      disabled,
      emojiMatches,
      handleInput,
      channelMatches,
      insertChannelLink,
      insertEmojiShortcode,
      insertMention,
      isOpen,
      onEscape,
      onLinkShortcut,
      onSubmitShortcut,
      publishActiveFormats,
      selectableMentions,
      setActiveSuggestionIndex,
      suggestionKind,
      tryFlushTrailingEmoticon,
      visibleSuggestionCount,
    ],
  );

  const handleBlur = useCallback(() => {
    // Sync flush so Send click (blur → submit same tick) sees emoji in parent state.
    // Suggestion-close stays deferred so listbox mousedown can set isSelectingRef.
    tryFlushTrailingEmoticon();
    if (blurTimeoutRef.current) {
      clearTimeout(blurTimeoutRef.current);
      blurTimeoutRef.current = null;
    }
    blurTimeoutRef.current = setTimeout(() => {
      blurTimeoutRef.current = null;
      if (!isSelectingRef.current) {
        closeSuggestions();
        onBlur?.();
      }
      isSelectingRef.current = false;
      publishActiveFormats();
    }, 150);
  }, [
    closeSuggestions,
    onBlur,
    publishActiveFormats,
    tryFlushTrailingEmoticon,
  ]);

  useEventListener("document", "selectionchange", () => {
    publishActiveFormats();
    const editor = editorRef.current;
    if (!editor) return;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      if (editor.contains(range.commonAncestorContainer)) {
        savedSelectionRangeRef.current = range.cloneRange();
      }
    }
    const caretOffset = getCaretOffset(editor);
    if (caretOffset != null) {
      savedCaretOffsetRef.current = caretOffset;
    }
  });

  useComposerActiveFormatsPublish(onActiveFormatsChange, publishActiveFormats);

  useScrollIntoViewWhen(
    () => listRef.current?.querySelector(`[data-index="${activeIndex}"]`),
    isOpen,
    { block: "nearest", resetKey: activeIndex },
  );

  // Capture-phase listener: contentEditable arrow keys are more reliable
  // here than React's delegated onKeyDown alone.
  useEventListener(
    editorElement,
    "keydown",
    (event) => {
      const currentEditor = editorRef.current;
      if (!currentEditor) return;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229
      ) {
        return;
      }
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;

      const exited = tryExitComposerInlineFormatOnArrow(
        currentEditor,
        event.key === "ArrowLeft" ? "left" : "right",
      );
      if (!exited) return;

      event.preventDefault();
      event.stopPropagation();
      handleInput();
      requestAnimationFrame(() => {
        publishActiveFormats();
      });
    },
    true,
  );

  useComposerBlurTimeoutCleanup(blurTimeoutRef);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        editorRef.current?.focus();
      },
      focusAtEnd: () => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.focus();
        const selection = window.getSelection();
        if (!selection) return;
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      },
      insertText,
      appendText,
      removeLastText,
      openMentions,
      applyFormat,
      insertLink,
      getSelectedPlainText: () => {
        const editor = editorRef.current;
        const selection = window.getSelection();
        if (editor && selection && selection.rangeCount > 0) {
          const range = selection.getRangeAt(0);
          if (editor.contains(range.commonAncestorContainer)) {
            savedSelectionRangeRef.current = range.cloneRange();
          }
        }
        return selection?.toString() ?? "";
      },
      getMarkdown: () =>
        editorRef.current ? htmlToMarkdown(editorRef.current) : "",
      flushTrailingEmoticon: tryFlushTrailingEmoticon,
    }),
    [
      applyFormat,
      appendText,
      insertLink,
      insertText,
      openMentions,
      removeLastText,
      tryFlushTrailingEmoticon,
    ],
  );

  const isDropdownVisible = isOpen && visibleSuggestionCount > 0;
  const activeOptionId = isDropdownVisible
    ? `${listboxId}-option-${activeIndex}`
    : undefined;

  return (
    <>
      <div
        ref={setEditorNode}
        id={id}
        contentEditable={!disabled}
        suppressContentEditableWarning
        // The placeholder is CSS-only, so it names the textbox when no label is passed.
        aria-label={ariaLabel || placeholder || undefined}
        aria-disabled={disabled || undefined}
        aria-expanded={isDropdownVisible ? true : undefined}
        aria-controls={isDropdownVisible ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        onInput={handleInput}
        onPaste={handlePaste}
        onKeyDown={handleKeyDown}
        onKeyUp={syncSuggestionsWithCaret}
        onMouseUp={syncSuggestionsWithCaret}
        onBlur={handleBlur}
        data-placeholder={placeholder}
        role="textbox"
        aria-multiline="true"
        className={cn(
          "outline-none focus:outline-none",
          "wrap-anywhere [word-break:break-word] whitespace-pre-wrap",
          // Host min-h (ROOM_COMPOSER_TEXTAREA_CLASSNAME) owns empty height;
          // shared placeholder classes keep Instant bone and live editor aligned.
          ROOM_COMPOSER_EDITOR_PLACEHOLDER_CLASSNAME,
          EDITOR_PROSE_CLASSNAME,
          className,
        )}
      />
      {typeof window !== "undefined" &&
        isDropdownVisible &&
        createPortal(
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            style={
              triggerPosition
                ? getSuggestionPopupFixedStyle(triggerPosition)
                : { top: VIEWPORT_PADDING_PX, left: VIEWPORT_PADDING_PX }
            }
            className={cn(
              "app-scrollbar bg-popover text-popover-foreground fixed z-50 overflow-y-auto rounded-xl border p-1 shadow-md",
              triggerPosition?.width == null && "w-72",
              !triggerPosition && "mt-1 max-h-60",
            )}
          >
            {suggestionKind === "emoji"
              ? emojiMatches.map((match, index) => (
                  <div
                    key={match.name}
                    id={`${listboxId}-option-${index}`}
                    data-index={index}
                    role="option"
                    aria-selected={index === activeIndex}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                      index === activeIndex &&
                        "bg-accent text-accent-foreground",
                    )}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      isSelectingRef.current = true;
                    }}
                    onClick={() => {
                      insertEmojiShortcode(match);
                      isSelectingRef.current = false;
                    }}
                    onMouseEnter={() => setActiveSuggestionIndex(() => index)}
                  >
                    <span
                      className="size-6 shrink-0 text-center text-base leading-6"
                      aria-hidden
                    >
                      {match.emoji}
                    </span>
                    <span className="truncate">:{match.name}:</span>
                  </div>
                ))
              : suggestionKind === "channel"
                ? channelMatches.map((channel, index) => (
                    <div
                      key={channel.id}
                      id={`${listboxId}-option-${index}`}
                      data-index={index}
                      role="option"
                      aria-selected={index === activeIndex}
                      className={cn(
                        "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                        index === activeIndex &&
                          "bg-accent text-accent-foreground",
                      )}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        isSelectingRef.current = true;
                      }}
                      onClick={() => {
                        insertChannelLink(channel);
                        isSelectingRef.current = false;
                      }}
                      onMouseEnter={() => setActiveSuggestionIndex(() => index)}
                    >
                      <div className="bg-muted flex size-6 shrink-0 items-center justify-center rounded-full">
                        <Hash
                          className="text-muted-foreground size-3.5"
                          aria-hidden
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate font-medium">
                          {channel.name}
                        </div>
                        <div className="text-muted-foreground truncate text-xs">
                          #{channel.slug}
                          {channel.organizationName
                            ? ` · ${channel.organizationName}`
                            : ""}
                        </div>
                      </div>
                    </div>
                  ))
                : mentionGroups
                  ? (() => {
                      let optionIndex = 0;
                      return mentionGroups.map((group) => (
                        <div key={group.id}>
                          <div
                            role="presentation"
                            className="text-muted-foreground px-2 py-1.5 text-xs font-medium"
                          >
                            {group.label}
                          </div>
                          {group.items.map((mention) => {
                            const index = optionIndex;
                            optionIndex += 1;
                            return (
                              <div
                                key={mention.key}
                                id={`${listboxId}-option-${index}`}
                                data-index={index}
                                role="option"
                                aria-selected={index === activeIndex}
                                className={cn(
                                  "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                                  index === activeIndex &&
                                    "bg-accent text-accent-foreground",
                                )}
                                onMouseDown={(event) => {
                                  event.preventDefault();
                                  isSelectingRef.current = true;
                                }}
                                onClick={() => {
                                  insertMention(mention);
                                  isSelectingRef.current = false;
                                }}
                                onMouseEnter={() =>
                                  setActiveSuggestionIndex(() => index)
                                }
                              >
                                {renderMentionItem ? (
                                  renderMentionItem(
                                    mention,
                                    index === activeIndex,
                                  )
                                ) : (
                                  <>
                                    <div className="bg-muted flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium">
                                      {mention.value.charAt(0).toUpperCase()}
                                    </div>
                                    <span className="truncate">
                                      {mention.value}
                                    </span>
                                  </>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ));
                    })()
                  : selectableMentions.map((mention, index) => (
                      <div
                        key={mention.key}
                        id={`${listboxId}-option-${index}`}
                        data-index={index}
                        role="option"
                        aria-selected={index === activeIndex}
                        className={cn(
                          "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                          index === activeIndex &&
                            "bg-accent text-accent-foreground",
                        )}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          isSelectingRef.current = true;
                        }}
                        onClick={() => {
                          insertMention(mention);
                          isSelectingRef.current = false;
                        }}
                        onMouseEnter={() =>
                          setActiveSuggestionIndex(() => index)
                        }
                      >
                        {renderMentionItem ? (
                          renderMentionItem(mention, index === activeIndex)
                        ) : (
                          <>
                            <div className="bg-muted flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium">
                              {mention.value.charAt(0).toUpperCase()}
                            </div>
                            <span className="truncate">{mention.value}</span>
                          </>
                        )}
                      </div>
                    ))}
          </div>,
          document.body,
        )}
    </>
  );
}
