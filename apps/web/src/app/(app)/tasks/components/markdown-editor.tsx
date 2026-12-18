"use client";

import type { DriveFile } from "@sokosumi/core-client";
import {
  Bold,
  Code,
  Heading2,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Paperclip,
  RemoveFormatting,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { AttachmentSubmenu } from "@/components/drive/attachment-submenu";
import { DriveFilePicker } from "@/components/drive/drive-file-picker";
import { Button } from "@/components/ui/button";
import {
  createMentionSpan,
  deslugifyMentionSlug,
  filterNormalizedMentions,
  findPositionForOffset,
  getActiveTrigger,
  getCaretRect,
  getPopupPositionFromRect,
  MENTION_CLASSNAME,
  type MentionRecordEntry,
  type NormalizedMention,
  serializeEditor,
  setCaretAfterNode,
  shouldAppendTrailingSpace,
  type TriggerPosition,
  UNKNOWN_MENTION_CLASSNAME,
  VIEWPORT_PADDING_PX,
} from "@/components/ui/mention-textarea-utils";
import { useUiMessages } from "@/components/ui/use-ui-messages";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useMarkdownEditorBlurTimeoutCleanup } from "@/hooks/effects/use-markdown-editor-blur-timeout-cleanup";
import { useMarkdownEditorFormatToolbarWidth } from "@/hooks/effects/use-markdown-editor-format-toolbar-width";
import { useMarkdownEditorValueSync } from "@/hooks/effects/use-markdown-editor-value-sync";
import { useScrollIntoViewWhen } from "@/hooks/effects/use-scroll-into-view-when";
import { cn } from "@/lib/utils";
import { clearComposerFormat } from "@/lib/utils/composer-clear-format";
import {
  htmlToMarkdown,
  markdownToHtml,
} from "@/lib/utils/composer-markdown-dom";
import { withEditableTextSize } from "@/lib/utils/editable-text-size";
import {
  normalizeUrl,
  syncMarkdownEditorEmptyState,
} from "@/lib/utils/markdown-editor-utils";
import { slugifyMentionValue } from "@/lib/utils/mention-parser";

interface MarkdownEditorProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  onSubmitShortcut?: () => void;
  placeholder?: string;
  variant?: "field" | "document";
  ariaLabel?: string;
  className?: string;
  editorClassName?: string;
  style?: React.CSSProperties;
  onAttachClick?: () => void;
  attachLabel?: string;
  isAttachmentUploading?: boolean;
  mentions?: Record<string, MentionRecordEntry>;
  renderMentionItem?: (
    mention: NormalizedMention,
    isActive: boolean,
  ) => ReactNode;
}

interface MarkdownFormatToolsProps {
  onBold: () => void;
  onItalic: () => void;
  onCode: () => void;
  onLink: () => void;
  onHeading: () => void;
  onBulletList: () => void;
  onNumberedList: () => void;
  onCleanFormat: () => void;
}

const FORMAT_TOOL_BUTTON_CLASSNAME = "size-7 cursor-pointer p-0";

function preventEditorSelectionLoss(event: { preventDefault: () => void }) {
  event.preventDefault();
}

function MarkdownFormatTools({
  onBold,
  onItalic,
  onCode,
  onLink,
  onHeading,
  onBulletList,
  onNumberedList,
  onCleanFormat,
}: MarkdownFormatToolsProps) {
  const tUi = useUiMessages();

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={FORMAT_TOOL_BUTTON_CLASSNAME}
        onPointerDown={preventEditorSelectionLoss}
        onMouseDown={preventEditorSelectionLoss}
        onClick={onBold}
        title={tUi("markdownBold")}
        aria-label={tUi("markdownBold")}
      >
        <Bold className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={FORMAT_TOOL_BUTTON_CLASSNAME}
        onPointerDown={preventEditorSelectionLoss}
        onMouseDown={preventEditorSelectionLoss}
        onClick={onItalic}
        title={tUi("markdownItalic")}
        aria-label={tUi("markdownItalic")}
      >
        <Italic className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={FORMAT_TOOL_BUTTON_CLASSNAME}
        onPointerDown={preventEditorSelectionLoss}
        onMouseDown={preventEditorSelectionLoss}
        onClick={onCode}
        title={tUi("markdownCode")}
        aria-label={tUi("markdownCode")}
      >
        <Code className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={FORMAT_TOOL_BUTTON_CLASSNAME}
        onPointerDown={preventEditorSelectionLoss}
        onMouseDown={preventEditorSelectionLoss}
        onClick={onLink}
        title={tUi("markdownLink")}
        aria-label={tUi("markdownLink")}
      >
        <Link2 className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={FORMAT_TOOL_BUTTON_CLASSNAME}
        onPointerDown={preventEditorSelectionLoss}
        onMouseDown={preventEditorSelectionLoss}
        onClick={onHeading}
        title={tUi("markdownHeading")}
        aria-label={tUi("markdownHeading")}
      >
        <Heading2 className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={FORMAT_TOOL_BUTTON_CLASSNAME}
        onPointerDown={preventEditorSelectionLoss}
        onMouseDown={preventEditorSelectionLoss}
        onClick={onBulletList}
        title={tUi("markdownBulletList")}
        aria-label={tUi("markdownBulletList")}
      >
        <List className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={FORMAT_TOOL_BUTTON_CLASSNAME}
        onPointerDown={preventEditorSelectionLoss}
        onMouseDown={preventEditorSelectionLoss}
        onClick={onNumberedList}
        title={tUi("markdownNumberedList")}
        aria-label={tUi("markdownNumberedList")}
      >
        <ListOrdered className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={FORMAT_TOOL_BUTTON_CLASSNAME}
        onPointerDown={preventEditorSelectionLoss}
        onMouseDown={preventEditorSelectionLoss}
        onClick={onCleanFormat}
        title={tUi("markdownClearFormatting")}
        aria-label={tUi("markdownClearFormatting")}
      >
        <RemoveFormatting className="size-3.5" aria-hidden />
      </Button>
    </>
  );
}

export interface MarkdownEditorHandle {
  insertText: (text: string) => void;
  /** Inserts at the end of the content, wherever the caret was. */
  appendText: (text: string) => void;
  insertLink: (label: string, url: string) => void;
  openDrivePicker: () => void;
  /** `atEnd` puts the caret after the content instead of before it. */
  focus: (options?: { atEnd?: boolean }) => void;
}

export const MarkdownEditor = forwardRef<
  MarkdownEditorHandle,
  MarkdownEditorProps
>(function MarkdownEditor(
  {
    id,
    value,
    onChange,
    onSubmitShortcut,
    placeholder,
    variant = "field",
    ariaLabel,
    className,
    editorClassName,
    style,
    onAttachClick,
    attachLabel,
    isAttachmentUploading = false,
    mentions = {},
    renderMentionItem,
  }: MarkdownEditorProps,
  ref,
) {
  const editorRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const formatToolbarRef = useRef<HTMLDivElement>(null);
  const savedSelectionRangeRef = useRef<Range | null>(null);
  const isSelectingRef = useRef(false);
  const isInternalChange = useRef(false);
  const blurTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [triggerPosition, setTriggerPosition] =
    useState<TriggerPosition | null>(null);
  const [drivePickerOpen, setDrivePickerOpen] = useState(false);
  const tUi = useUiMessages();

  const normalizedMentions = useMemo(() => {
    const entries = Object.entries(mentions);
    const normalized: NormalizedMention[] = [];

    for (const [key, mention] of entries) {
      if (!mention.value) continue;
      const slug = mention.slug
        ? mention.slug
        : slugifyMentionValue(mention.value);
      if (!slug) continue;
      normalized.push({
        key,
        value: mention.value,
        slug,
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
      map.set(mention.slug, mention.value);
    }
    return map;
  }, [normalizedMentions]);

  const resolveMentionDisplay = useCallback(
    (mentionKey: string, mentionSlug: string) => {
      const isKnown =
        keyToValue.has(mentionKey) || slugToValue.has(mentionSlug);
      const displayName =
        keyToValue.get(mentionKey) ??
        slugToValue.get(mentionSlug) ??
        slugToValue.get(slugifyMentionValue(mentionKey)) ??
        deslugifyMentionSlug(mentionSlug);

      return { displayName, isKnown };
    },
    [keyToValue, slugToValue],
  );

  const filteredMentions = useMemo(() => {
    if (query === null) return normalizedMentions;
    return filterNormalizedMentions(normalizedMentions, query);
  }, [normalizedMentions, query]);

  const openSuggestions = useCallback(
    ({
      nextQuery,
      nextTriggerPosition,
      nextActiveIndex = 0,
    }: {
      nextQuery: string;
      nextTriggerPosition: TriggerPosition | null;
      nextActiveIndex?: number;
    }) => {
      setQuery(nextQuery);
      setIsOpen(true);
      setActiveIndex(nextActiveIndex);
      setTriggerPosition(nextTriggerPosition);
    },
    [],
  );

  const closeSuggestions = useCallback(() => {
    setIsOpen(false);
    setQuery(null);
    setActiveIndex(0);
    setTriggerPosition(null);
  }, []);

  const convertMarkdownToHtml = useCallback(
    (text: string): string => markdownToHtml(text, resolveMentionDisplay),
    [resolveMentionDisplay],
  );

  const syncFromEditor = useCallback(() => {
    if (!editorRef.current) {
      return {
        markdown: "",
        text: "",
        caret: 0,
      };
    }

    syncMarkdownEditorEmptyState(editorRef.current);
    const markdown = htmlToMarkdown(editorRef.current);
    const { text, caret } = serializeEditor(editorRef.current);
    onChange(markdown);

    return { markdown, text, caret };
  }, [onChange]);

  const saveSelectionRange = useCallback(() => {
    const selection = window.getSelection();
    if (
      !selection ||
      selection.isCollapsed ||
      selection.rangeCount === 0 ||
      !editorRef.current
    ) {
      savedSelectionRangeRef.current = null;
      return;
    }

    const range = selection.getRangeAt(0);
    if (!editorRef.current.contains(range.commonAncestorContainer)) {
      savedSelectionRangeRef.current = null;
      return;
    }

    savedSelectionRangeRef.current = range.cloneRange();
  }, []);

  const restoreSavedSelection = useCallback(() => {
    const editor = editorRef.current;
    const saved = savedSelectionRangeRef.current;
    if (!editor || !saved) {
      return;
    }

    editor.focus();
    const selection = window.getSelection();
    if (!selection) {
      return;
    }

    selection.removeAllRanges();
    selection.addRange(saved);
  }, []);

  // Initialize editor content from value prop
  useMarkdownEditorValueSync(
    editorRef,
    isInternalChange,
    value,
    convertMarkdownToHtml,
  );

  const handleInput = useCallback(() => {
    if (editorRef.current) {
      isInternalChange.current = true;
      const { text, caret } = syncFromEditor();

      if (normalizedMentions.length === 0) {
        closeSuggestions();
        return;
      }

      const trigger = getActiveTrigger(text, caret);
      if (trigger) {
        const caretRect = getCaretRect(editorRef.current);
        const fallbackRect = editorRef.current.getBoundingClientRect();
        const position = caretRect
          ? getPopupPositionFromRect(caretRect)
          : getPopupPositionFromRect(fallbackRect);
        openSuggestions({
          nextQuery: trigger.query,
          nextTriggerPosition: position,
          nextActiveIndex: 0,
        });
        return;
      }

      closeSuggestions();
    }
  }, [
    closeSuggestions,
    normalizedMentions.length,
    openSuggestions,
    syncFromEditor,
  ]);

  const insertMention = useCallback(
    (mention: NormalizedMention) => {
      if (!editorRef.current) {
        return;
      }

      const { text, caret } = serializeEditor(editorRef.current);
      const trigger = getActiveTrigger(text, caret);
      if (!trigger) {
        closeSuggestions();
        return;
      }

      const range = document.createRange();
      const startPos = findPositionForOffset(
        editorRef.current,
        trigger.triggerStart,
      );
      const endPos = findPositionForOffset(editorRef.current, caret);
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
      range.deleteContents();

      const nextChar = text[caret];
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

      setCaretAfterNode(editorRef.current, caretNode);
      isInternalChange.current = true;
      syncFromEditor();
      closeSuggestions();
      editorRef.current.focus();
    },
    [closeSuggestions, resolveMentionDisplay, syncFromEditor],
  );

  const execCommand = useCallback(
    (command: string, value?: string) => {
      restoreSavedSelection();
      editorRef.current?.focus();
      document.execCommand(command, false, value);
      handleInput();
    },
    [handleInput, restoreSavedSelection],
  );

  const insertText = useCallback(
    (text: string) => {
      editorRef.current?.focus();
      let didInsert = false;
      try {
        didInsert = document.execCommand("insertText", false, text);
      } catch (_error) {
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
        } else if (editorRef.current) {
          editorRef.current.appendChild(document.createTextNode(text));
        }
      }

      handleInput();
    },
    [handleInput],
  );

  const appendText = useCallback(
    (text: string) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      insertText(text);
    },
    [insertText],
  );

  const insertHtml = useCallback(
    (html: string) => {
      editorRef.current?.focus();
      let didInsert = false;
      try {
        didInsert = document.execCommand("insertHTML", false, html);
      } catch (_error) {
        didInsert = false;
      }

      if (!didInsert && editorRef.current) {
        editorRef.current.insertAdjacentHTML("beforeend", html);
      }

      handleInput();
    },
    [handleInput],
  );

  const insertLink = useCallback(
    (label: string, url: string) => {
      editorRef.current?.focus();
      const safeLabel = label.replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const safeUrl = url.replace(/"/g, "&quot;");
      const anchorHtml = `<a href="${safeUrl}">${safeLabel}</a>`;

      let didInsert = false;
      try {
        didInsert = document.execCommand("insertHTML", false, anchorHtml);
      } catch (_error) {
        didInsert = false;
      }

      if (!didInsert) {
        insertHtml(anchorHtml);
        return;
      }

      handleInput();
    },
    [handleInput, insertHtml],
  );

  const handleBold = useCallback(() => execCommand("bold"), [execCommand]);
  const handleItalic = useCallback(() => execCommand("italic"), [execCommand]);
  const handleCode = () => {
    restoreSavedSelection();
    const text = window.getSelection()?.toString() ?? "";
    const escapedText = (text || "code")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    if (text.includes("\n")) {
      insertHtml(`<pre><code>${escapedText}</code></pre>`);
      return;
    }
    insertHtml(`<code>${escapedText}</code>`);
  };
  const handleLink = () => {
    const url = prompt(tUi("markdownEnterUrl"));
    if (!url) {
      return;
    }

    const normalizedUrl = normalizeUrl(url);
    if (!normalizedUrl) {
      return;
    }

    restoreSavedSelection();
    const selectedText = window.getSelection()?.toString() ?? "";
    if (selectedText.trim().length > 0) {
      execCommand("createLink", normalizedUrl);
      return;
    }

    insertLink("link", normalizedUrl);
  };
  const handleHeading = () => {
    execCommand("formatBlock", "h2");
  };
  const handleBulletList = () => {
    execCommand("insertUnorderedList");
  };
  const handleNumberedList = () => {
    execCommand("insertOrderedList");
  };
  const handleCleanFormat = useCallback(() => {
    restoreSavedSelection();
    const editor = editorRef.current;
    if (!editor) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return;

    clearComposerFormat(editor, range);
    handleInput();
  }, [handleInput, restoreSavedSelection]);

  function handleDriveFileSelect(file: DriveFile) {
    insertLink(file.name, file.fileUrl);
    insertText("\n");
  }

  const getCurrentTriggerAtCaret = useCallback(() => {
    if (!editorRef.current) return null;
    const { text, caret } = serializeEditor(editorRef.current);
    return getActiveTrigger(text, caret);
  }, []);

  const syncMentionSuggestionsWithCaret = useCallback(() => {
    if (!isOpen) return;
    const trigger = getCurrentTriggerAtCaret();
    if (!trigger) {
      closeSuggestions();
    }
  }, [closeSuggestions, getCurrentTriggerAtCaret, isOpen]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const hasModifier = e.metaKey || e.ctrlKey || e.altKey;
      const currentTrigger = getCurrentTriggerAtCaret();
      const isMentionDropdownVisible = isOpen && filteredMentions.length > 0;
      const isCaretOnMentionTrigger = Boolean(currentTrigger);
      const isMentionKeyboardActive =
        isMentionDropdownVisible && isCaretOnMentionTrigger;

      if (isMentionKeyboardActive && !hasModifier) {
        if (key === "escape") {
          e.preventDefault();
          closeSuggestions();
          return;
        }

        if (key === "arrowdown") {
          e.preventDefault();
          setActiveIndex((prev) =>
            prev + 1 < filteredMentions.length ? prev + 1 : 0,
          );
          return;
        }

        if (key === "arrowup") {
          e.preventDefault();
          setActiveIndex((prev) =>
            prev - 1 >= 0 ? prev - 1 : filteredMentions.length - 1,
          );
          return;
        }

        if (key === "enter" || key === "tab") {
          e.preventDefault();
          const mention = filteredMentions[activeIndex];
          if (mention) {
            insertMention(mention);
          }
          return;
        }
      }

      // Plain Enter uses native contentEditable behavior. If suggestions are
      // stale, close them but do not block the browser's newline insertion.
      if (
        key === "enter" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !isMentionKeyboardActive
      ) {
        if (isOpen) {
          closeSuggestions();
        }
      }

      // Cmd/Ctrl + Enter to submit parent form when provided.
      if ((e.metaKey || e.ctrlKey) && key === "enter") {
        if (!e.shiftKey && !e.altKey) {
          e.preventDefault();
          onSubmitShortcut?.();
          return;
        }
      }

      // Cmd/Ctrl + B for bold
      if ((e.metaKey || e.ctrlKey) && key === "b") {
        e.preventDefault();
        handleBold();
        return;
      }

      // Cmd/Ctrl + I for italic
      if ((e.metaKey || e.ctrlKey) && key === "i") {
        e.preventDefault();
        handleItalic();
      }
    },
    [
      activeIndex,
      closeSuggestions,
      filteredMentions,
      getCurrentTriggerAtCaret,
      handleBold,
      handleItalic,
      insertMention,
      isOpen,
      onSubmitShortcut,
    ],
  );

  const handleBlur = useCallback(() => {
    blurTimeoutRef.current = setTimeout(() => {
      if (!isSelectingRef.current) {
        closeSuggestions();
      }
      isSelectingRef.current = false;
    }, 150);
  }, [closeSuggestions]);

  const handleItemMouseDown = useCallback(() => {
    isSelectingRef.current = true;
  }, []);

  const handleItemClick = useCallback(
    (mention: NormalizedMention) => {
      insertMention(mention);
      isSelectingRef.current = false;
    },
    [insertMention],
  );

  useScrollIntoViewWhen(
    () => listRef.current?.querySelector(`[data-index="${activeIndex}"]`),
    isOpen,
    { block: "nearest", resetKey: activeIndex },
  );

  useMarkdownEditorBlurTimeoutCleanup(blurTimeoutRef);

  const [rawSelectionRect, setSelectionRect] = useState<DOMRect | null>(null);
  const [prevVariant, setPrevVariant] = useState(variant);
  if (prevVariant !== variant) {
    setPrevVariant(variant);
    if (variant !== "document" && rawSelectionRect !== null) {
      setSelectionRect(null);
    }
  }
  const selectionRect = variant === "document" ? rawSelectionRect : null;

  const updateSelectionToolbar = useCallback(() => {
    if (variant !== "document") {
      savedSelectionRangeRef.current = null;
      setSelectionRect(null);
      return;
    }

    const selection = window.getSelection();
    if (
      !selection ||
      selection.isCollapsed ||
      selection.rangeCount === 0 ||
      !editorRef.current
    ) {
      savedSelectionRangeRef.current = null;
      setSelectionRect(null);
      return;
    }

    const range = selection.getRangeAt(0);
    if (!editorRef.current.contains(range.commonAncestorContainer)) {
      savedSelectionRangeRef.current = null;
      setSelectionRect(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      savedSelectionRangeRef.current = null;
      setSelectionRect(null);
      return;
    }

    saveSelectionRange();
    setSelectionRect(rect);
  }, [saveSelectionRange, variant]);

  useEventListener(
    variant === "document" ? "document" : null,
    "selectionchange",
    updateSelectionToolbar,
  );

  useImperativeHandle(
    ref,
    () => ({
      insertText,
      appendText,
      insertLink,
      openDrivePicker: () => setDrivePickerOpen(true),
      focus: (options) => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.focus();
        if (!options?.atEnd) return;
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      },
    }),
    [insertText, appendText, insertLink],
  );

  const editorTop = editorRef.current?.getBoundingClientRect().top ?? 0;
  const placeFormatToolbarBelow =
    selectionRect != null && selectionRect.top - editorTop < 40;

  const formatToolbarWidth = useMarkdownEditorFormatToolbarWidth(
    formatToolbarRef,
    selectionRect,
  );

  const formatToolbarLeft =
    selectionRect == null
      ? 0
      : (() => {
          const centerX = selectionRect.left + selectionRect.width / 2;
          const halfWidth = formatToolbarWidth / 2;
          const minCenter = VIEWPORT_PADDING_PX + halfWidth;
          const maxCenter = window.innerWidth - VIEWPORT_PADDING_PX - halfWidth;
          return Math.min(maxCenter, Math.max(minCenter, centerX));
        })();

  return (
    <div
      className={cn(
        variant === "document"
          ? "rounded-none border-0"
          : "focus-within:border-ring rounded-md border transition-[color]",
        className,
      )}
      style={style}
    >
      {variant === "field" ? (
        <div
          role="toolbar"
          aria-label={tUi("format")}
          className="bg-card-background flex flex-wrap items-center gap-0.5 rounded-t-[inherit] border-b px-2 py-1.5"
        >
          <MarkdownFormatTools
            onBold={handleBold}
            onItalic={handleItalic}
            onCode={handleCode}
            onLink={handleLink}
            onHeading={handleHeading}
            onBulletList={handleBulletList}
            onNumberedList={handleNumberedList}
            onCleanFormat={handleCleanFormat}
          />
          {onAttachClick ? (
            <AttachmentSubmenu
              onUploadClick={onAttachClick}
              onDriveClick={() => setDrivePickerOpen(true)}
              disabled={isAttachmentUploading}
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={FORMAT_TOOL_BUTTON_CLASSNAME}
                title={attachLabel}
                aria-label={attachLabel}
                disabled={isAttachmentUploading}
              >
                <Paperclip className="size-3.5" />
              </Button>
            </AttachmentSubmenu>
          ) : null}
          {isAttachmentUploading ? (
            <div className="ml-auto inline-flex items-center pr-1">
              <Loader2
                className="text-muted-foreground size-3.5 animate-spin motion-reduce:animate-pulse"
                aria-hidden
              />
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1">
        <div
          ref={editorRef}
          id={id}
          contentEditable
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onKeyUp={() => {
            syncMentionSuggestionsWithCaret();
            updateSelectionToolbar();
          }}
          onMouseUp={() => {
            syncMentionSuggestionsWithCaret();
            updateSelectionToolbar();
          }}
          onBlur={handleBlur}
          role="textbox"
          aria-label={ariaLabel}
          aria-multiline="true"
          className={withEditableTextSize(
            "markdown-compose-surface peer",
            "app-scrollbar max-h-48 min-h-32 overflow-x-hidden overflow-y-auto py-2",
            variant === "document" ? "px-0" : "px-3",
            "outline-none focus:outline-none",
            "wrap-anywhere [word-break:break-word] whitespace-pre-wrap",
            "[&_em]:italic [&_i]:italic [&_strong]:font-bold [&_b]:font-bold [&_u]:underline [&_s]:line-through",
            "[&_code]:bg-muted [&_code]:rounded [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs",
            "[&_pre]:app-scrollbar [&_pre]:bg-muted [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:p-2 [&_pre]:whitespace-pre",
            "[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-xs",
            "[&_a]:text-foreground [&_a]:underline",
            "[&_blockquote]:border-input [&_blockquote]:border-l-2 [&_blockquote]:pl-3",
            "[&_h1]:mt-2 [&_h1]:mb-1 [&_h1]:text-xl [&_h1]:font-bold",
            "[&_h2]:mt-2 [&_h2]:mb-1 [&_h2]:text-lg [&_h2]:font-semibold",
            "[&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:text-base [&_h3]:font-semibold",
            "[&_li]:ml-4 [&_ol>li]:list-decimal [&_ul>li]:list-disc",
            "[&_span[data-mention-key]]:text-foreground [&_span[data-mention-key]]:cursor-pointer [&_span[data-mention-key]]:font-semibold [&_span[data-mention-key]]:hover:underline",
            editorClassName,
          )}
        />
        <div
          aria-hidden="true"
          className={withEditableTextSize(
            "pointer-events-none absolute inset-x-0 top-0 hidden py-2 text-muted-foreground peer-data-[empty]:block peer-empty:block",
            variant === "document" ? "px-0" : "px-3",
          )}
        >
          {placeholder ?? tUi("markdownEnterDetails")}
        </div>
      </div>
      {typeof window !== "undefined" &&
        isOpen &&
        filteredMentions.length > 0 &&
        createPortal(
          <div
            ref={listRef}
            role="listbox"
            data-task-form-portal=""
            style={
              triggerPosition
                ? { top: triggerPosition.top, left: triggerPosition.left }
                : { top: VIEWPORT_PADDING_PX, left: VIEWPORT_PADDING_PX }
            }
            className={cn(
              "app-scrollbar bg-popover text-popover-foreground pointer-events-auto fixed z-50 max-h-60 w-72 overflow-y-auto rounded-md border p-1 shadow-md",
              !triggerPosition && "mt-1",
            )}
          >
            {filteredMentions.map((mention, index) => (
              <div
                key={mention.key}
                data-index={index}
                role="option"
                aria-selected={index === activeIndex}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm",
                  index === activeIndex && "bg-accent text-accent-foreground",
                )}
                onMouseDown={handleItemMouseDown}
                onClick={() => handleItemClick(mention)}
                onMouseEnter={() => setActiveIndex(index)}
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
      {typeof window !== "undefined" &&
        variant === "document" &&
        selectionRect &&
        !isOpen &&
        createPortal(
          <div
            ref={formatToolbarRef}
            role="toolbar"
            aria-label={tUi("format")}
            data-task-form-portal=""
            className="bg-popover text-popover-foreground border-border pointer-events-auto fixed z-50 flex cursor-pointer items-center gap-0.5 rounded-md border p-0.5 shadow-md"
            style={{
              top: placeFormatToolbarBelow
                ? selectionRect.bottom
                : selectionRect.top,
              left: formatToolbarLeft,
              transform: placeFormatToolbarBelow
                ? "translate(-50%, 8px)"
                : "translate(-50%, calc(-100% - 8px))",
            }}
            onPointerDown={preventEditorSelectionLoss}
            onMouseDown={preventEditorSelectionLoss}
          >
            <MarkdownFormatTools
              onBold={handleBold}
              onItalic={handleItalic}
              onCode={handleCode}
              onLink={handleLink}
              onHeading={handleHeading}
              onBulletList={handleBulletList}
              onNumberedList={handleNumberedList}
              onCleanFormat={handleCleanFormat}
            />
          </div>,
          document.body,
        )}
      <DriveFilePicker
        open={drivePickerOpen}
        onOpenChange={setDrivePickerOpen}
        onSelect={handleDriveFileSelect}
      />
    </div>
  );
});
