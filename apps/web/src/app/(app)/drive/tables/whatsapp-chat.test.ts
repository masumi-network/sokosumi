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

  it("reads an iOS export with seconds and brackets, skipping its notices", () => {
    const text = [
      "\u200e[03.11.26, 08:15:02] Bakery team: \u200eMessages and calls are end-to-end encrypted.",
      "[03.11.26, 08:16:44] Ana: Morning",
      "\u200e[03.11.26, 08:17:01] Ben: \u200eimage omitted",
      "[03.11.26, 08:18:30] Ben: Fresh rolls",
    ].join("\r\n");
    expect(whatsappChatRows(text)).toEqual([
      ["2026-11-03", "08:16", "Ana", "Morning"],
      ["2026-11-03", "08:18", "Ben", "Fresh rolls"],
    ]);
  });

  it("reads Spanish p. m. and year-first stamps", () => {
    expect(
      whatsappChatRows("28/11/26, 9:41\u00a0p.\u00a0m. - Ana: hola"),
    ).toEqual([["2026-11-28", "21:41", "Ana", "hola"]]);
    expect(
      whatsappChatRows(
        "2026-11-28, 09:06 - Ana: hej\n[2026-11-29 18:50:00] Ben: tack",
      ),
    ).toEqual([
      ["2026-11-28", "09:06", "Ana", "hej"],
      ["2026-11-29", "18:50", "Ben", "tack"],
    ]);
  });

  it("takes the date order under which messages never go back in time", () => {
    const text = [
      "12/10/26, 9:00 a. m. - Ana: one",
      "1/11/26, 9:00 a. m. - Ana: two",
      "2/11/26, 9:00 a. m. - Ana: three",
    ].join("\n");
    expect(whatsappChatRows(text).map((row) => row[0])).toEqual([
      "2026-10-12",
      "2026-11-01",
      "2026-11-02",
    ]);
  });

  it("keeps a message line that starts with a date and time but no stamp", () => {
    const text = [
      "28/11/2026, 09:06 - Ana: Plan",
      "28/11/2026, 10:00 meeting",
      "then lunch",
    ].join("\n");
    expect(whatsappChatRows(text)[0][3]).toBe(
      "Plan\n28/11/2026, 10:00 meeting\nthen lunch",
    );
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
    expect(isWhatsAppExport("_chat (1).txt")).toBe(true);
    expect(isWhatsAppExport("_chat 2.txt")).toBe(true);
    expect(isWhatsAppExport("notes.txt")).toBe(false);
    expect(isWhatsAppExport("WhatsApp Chat with Ana.zip")).toBe(false);
  });
});
