import { render, screen } from "@testing-library/react";
import { createTranslator } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "App.Mailboxes.ComposePause") =>
    createTranslator({ locale: "en", messages: en, namespace }),
  getFormatter: async () => ({ dateTime: () => "Dec 30, 2026" }),
}));

import { ComposePause } from "./compose-pause";

describe("ComposePause", () => {
  it.each(["complained", "bounced"] as const)(
    "says why (%s), until when, and that replies go on",
    async (reason) => {
      render(await ComposePause({ pause: { reason, until: new Date() } }));
      const notice = screen.getByRole("status");
      expect(notice).toHaveTextContent(en.App.Mailboxes.ComposePause[reason]);
      expect(notice).toHaveTextContent("Dec 30, 2026");
      expect(notice).toHaveTextContent("You can still reply");
    },
  );
});
