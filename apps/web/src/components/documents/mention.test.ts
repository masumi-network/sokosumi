import { describe, expect, it } from "vitest";
import { contactMention, mentionMenuPosition, mentionQuery } from "./mention";

describe("mentionQuery", () => {
  it("opens on @ at the start of a line or after a space", () => {
    expect(mentionQuery("@")).toEqual({ query: "", offset: 0 });
    expect(mentionQuery("Met @Ad")).toEqual({ query: "Ad", offset: 4 });
    expect(mentionQuery("Met @Ada Lo")).toEqual({ query: "Ada Lo", offset: 4 });
    expect(mentionQuery("Met @Zoë")).toEqual({ query: "Zoë", offset: 4 });
  });

  it("stays closed inside an email address and after a second space", () => {
    expect(mentionQuery("mail ada@example.com")).toBeNull();
    expect(mentionQuery("@Ada Lovelace said")).toBeNull();
    expect(mentionQuery("no at sign")).toBeNull();
  });
});

describe("contactMention", () => {
  it("writes a contact link the contact's panel can find", () => {
    expect(contactMention({ id: "c-1", name: "Ada Lovelace" })).toBe(
      "[@Ada Lovelace](/contacts?contact=c-1) ",
    );
  });

  it("escapes the name so it cannot end the link early or turn bold", () => {
    expect(contactMention({ id: "c-2", name: "Ada [CEO]" })).toBe(
      "[@Ada \\[CEO\\]](/contacts?contact=c-2) ",
    );
    expect(contactMention({ id: "c-3", name: "*Ada*" })).toBe(
      "[@\\*Ada\\*](/contacts?contact=c-3) ",
    );
  });
});

describe("mentionMenuPosition", () => {
  const viewport = { width: 375, height: 812 };

  it("opens under the caret and stays inside a phone's width", () => {
    expect(mentionMenuPosition({ left: 300, bottom: 200 }, viewport)).toEqual({
      left: 79,
      top: 206,
    });
  });

  it("opens above the caret near the bottom of the window", () => {
    expect(mentionMenuPosition({ left: 20, bottom: 700 }, viewport)).toEqual({
      left: 20,
      bottom: 140,
    });
  });
});
