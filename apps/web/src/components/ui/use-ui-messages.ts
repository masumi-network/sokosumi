"use client";

import * as nextIntl from "next-intl";

const FALLBACK_UI_MESSAGES = {
  close: "Close",
  commandPaletteTitle: "Command palette",
  commandPaletteDescription: "Search for a command to run…",
  sidebarTitle: "Sidebar",
  sidebarDescription: "Displays the mobile sidebar.",
  pagination: "Pagination",
  colorPlaceholder: "Select color",
  presetColors: "Preset colors",
  colorPickerInput: "Choose color",
  colorHexInput: "Hex color value",
  selectColor: "Select color {color}",
  fileUploadLabel: "File upload",
  fileUploadMaxFiles: "Maximum {max} files allowed",
  fileUploadTypeNotAccepted: "File type not accepted",
  fileUploadTooLarge: "File too large",
  fileUploadFailed: "Upload failed",
  fileUploadStatusError: "Error: {error}",
  fileUploadStatusUploading: "Uploading: {progress}% complete",
  fileUploadStatusSuccess: "Upload complete",
  fileUploadStatusIdle: "Ready to upload",
  removeFile: "Remove file",
  retry: "Retry",
  imageCopied: "Image copied",
  imageCopyFailed: "Failed to copy image",
  inputGroups: "Input groups",
  skipToContent: "Skip to main content",
  loading: "Loading",
  loadingCalendar: "Loading calendar",
  connections: "Connections",
  format: "Format",
  markdownBold: "Bold (Cmd+B)",
  markdownItalic: "Italic (Cmd+I)",
  markdownCode: "Code",
  markdownLink: "Link",
  markdownHeading: "Heading",
  markdownBulletList: "Bullet list",
  markdownNumberedList: "Numbered list",
  markdownClearFormatting: "Clear formatting",
  markdownEnterDetails: "Enter details…",
  markdownEnterUrl: "Enter URL:",
} as const;

export type UiMessageKey = keyof typeof FALLBACK_UI_MESSAGES;

/**
 * Reads `Components.Ui` translations when mounted inside `NextIntlClientProvider`,
 * falling back to English strings when `Components.Ui` is absent (for example in
 * isolated unit tests with partial message providers or no provider).
 */
export function useUiMessages() {
  const uiMessages = useOptionalUiMessageBag();
  return (key: UiMessageKey, values?: Record<string, string | number>) => {
    const raw = uiMessages?.[key];
    const template = typeof raw === "string" ? raw : FALLBACK_UI_MESSAGES[key];
    return formatMessage(template, values);
  };
}

function useOptionalUiMessageBag(): Record<string, unknown> | null {
  try {
    const messages =
      typeof nextIntl.useMessages === "function"
        ? nextIntl.useMessages()
        : null;
    if (
      !messages ||
      typeof messages !== "object" ||
      !("Components" in messages)
    ) {
      return null;
    }
    const components = messages.Components;
    if (
      !components ||
      typeof components !== "object" ||
      !("Ui" in components)
    ) {
      return null;
    }
    const ui = components.Ui;
    return ui && typeof ui === "object"
      ? (ui as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function formatMessage(
  template: string,
  values?: Record<string, string | number>,
): string {
  let text = template;
  if (values) {
    for (const [k, v] of Object.entries(values)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}
