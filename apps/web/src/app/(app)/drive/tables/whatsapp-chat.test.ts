import { describe, expect, it } from "vitest";
import { isWhatsAppExport, whatsappChatRows } from "./whatsapp-chat";

describe("whatsappChatRows", () => {
  it("reads an Android export, day first, 24h, with a multi-line message", () => {
    const text = [
      "28/11/2026, 09:05 - Messages and calls are end-to-end encrypted.",
      "28/11/2026, 09:06 - Ana: Flour order is in",
      "second line",
      "",
      "third line",
      "28/11/2026, 13:40 - Ben Okafor: Thanks: see you",
    ].join("\n");
    expect(whatsappChatRows(text)).toEqual([
      [
        "2026-11-28",
        "09:06",
        "Ana",
        "Flour order is in\nsecond line\n\nthird line",
      ],
      ["2026-11-28", "13:40", "Ben Okafor", "Thanks: see you"],
    ]);
  });

  it("reads an iOS export with seconds, brackets and U+200E marks", () => {
    const text = [
      "\u200e[03.11.26, 08:15:02] Bakery team: \u200eMessages and calls are end-to-end encrypted.",
      "[03.11.26, 08:16:44] Ana: Morning",
      "\u200e[03.11.26, 08:17:01] Ben: \u200eimage omitted",
    ].join("\r\n");
    expect(whatsappChatRows(text)).toEqual([
      [
        "2026-11-03",
        "08:15",
        "Bakery team",
        "Messages and calls are end-to-end encrypted.",
      ],
      ["2026-11-03", "08:16", "Ana", "Morning"],
      ["2026-11-03", "08:17", "Ben", "image omitted"],
    ]);
  });

  it("reads month first when a second number passes 12, and turns 12h into 24h", () => {
    const text = [
      "11/2/26, 9:41\u202fPM - Ana: late",
      "11/28/26, 12:05 AM - Ben: midnight",
      "[11/28/26, 12:30:00 PM] Ana: noon",
    ].join("\n");
    expect(whatsappChatRows(text)).toEqual([
      ["2026-11-02", "21:41", "Ana", "late"],
      ["2026-11-28", "00:05", "Ben", "midnight"],
      ["2026-11-28", "12:30", "Ana", "noon"],
    ]);
  });

  it("reads ambiguous dates day first on a 24h clock and month first on a 12h clock", () => {
    expect(whatsappChatRows("02/03/26, 10:00 - Ana: hi")[0][0]).toBe(
      "2026-03-02",
    );
    expect(whatsappChatRows("02/03/26, 10:00 AM - Ana: hi")[0][0]).toBe(
      "2026-02-03",
    );
  });

  it("returns no rows for text that is not a chat export", () => {
    expect(whatsappChatRows("Shopping list\nflour\neggs")).toEqual([]);
  });
});

describe("isWhatsAppExport", () => {
  it("knows Android and iOS export names", () => {
    expect(isWhatsAppExport("WhatsApp Chat with Bakery team.txt")).toBe(true);
    expect(isWhatsAppExport("WhatsApp-Chat mit Ana.txt")).toBe(true);
    expect(isWhatsAppExport("_chat.txt")).toBe(true);
    expect(isWhatsAppExport("notes.txt")).toBe(false);
    expect(isWhatsAppExport("WhatsApp Chat with Ana.zip")).toBe(false);
  });
});
