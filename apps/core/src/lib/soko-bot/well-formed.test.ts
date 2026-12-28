import { describe, expect, it } from "vitest";
import { boundedExcerpt, wellFormed } from "./well-formed";

describe("boundedExcerpt", () => {
  it("repairs lone surrogates even when the text fits", () => {
    expect(boundedExcerpt("abc\ud83d", 10)).toBe("abc�");
  });

  it("uses a well-formed prefix when the omission marker cannot fit with text", () => {
    const text = "A😀 long line that needs truncation";
    const gap = "\n[excerpt omitted]\n";
    expect(boundedExcerpt(text, -1)).toBe("");
    expect(boundedExcerpt(text, 0)).toBe("");
    expect(boundedExcerpt(text, 2)).toBe("A�");
    expect(boundedExcerpt(text, gap.length)).toBe(text.slice(0, gap.length));
    expect(boundedExcerpt(text, gap.length + 1)).toBe(gap + "n");
  });
});

describe("wellFormed", () => {
  it("repairs half an emoji anywhere in a model request", () => {
    const repaired = wellFormed({
      prompt: [
        {
          role: "tool",
          content: [{ type: "tool-result", output: { value: "page \ud83d" } }],
        },
      ],
    });
    expect(JSON.stringify(repaired)).not.toMatch(/\\ud83d/);
    expect(repaired.prompt[0].content[0].output.value).toBe("page �");
  });

  it("keeps whole emoji, numbers and bytes as they are", () => {
    const bytes = new Uint8Array([1, 2]);
    const repaired = wellFormed({ text: "ok 😀", n: 3, file: bytes });
    expect(repaired).toEqual({ text: "ok 😀", n: 3, file: bytes });
    expect(repaired.file).toBe(bytes);
  });
});
