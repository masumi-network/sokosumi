import { describe, expect, it } from "vitest";
import { withoutSokosumiLinks } from "./cmo-links.js";

const web = "https://app.sokosumi.com";

function threadCpuMs(run: () => void): number {
  const started = process.threadCpuUsage();
  run();
  const elapsed = process.threadCpuUsage(started);
  return (elapsed.user + elapsed.system) / 1_000;
}

describe("withoutSokosumiLinks", () => {
  it("reads a link Cuso wrote with spaces around its address", () => {
    expect(
      withoutSokosumiLinks(
        "[Open the content tracker]( /drive/tables/01a1f158 ) has three rows.",
        "https://app.sokosumi.com",
      ),
    ).toBe("Open the content tracker has three rows.");
  });

  it("drops a receipt's bracketed link into Sokosumi", () => {
    expect(
      withoutSokosumiLinks(
        "Started image ([Open in Content Studio](/studio?projectId=p1)).",
        web,
      ),
    ).toBe("Started image.");
  });

  it("cleans orphan punctuation when dropping comma-separated Sokosumi receipt links", () => {
    expect(
      withoutSokosumiLinks(
        "Updated social post (3×): ([Open post](/social?projectId=p1&postId=s1)), ([Open post](/social?projectId=p1&postId=s2)), ([Open post](/social?projectId=p1&postId=s3)).",
        web,
      ),
    ).toBe("Updated social post (3×).");
    expect(
      withoutSokosumiLinks(
        [
          "Updated social post (2×): ([Open post](/social?projectId=p1&postId=s1)), ([Open post](/social?projectId=p1&postId=s2)).",
          "Created task [Launch](/tasks/t1) → Elena.",
          "Started image (2×): ([Open in Content Studio](/studio?projectId=p1&job=1)), ([Open in Content Studio](/studio?projectId=p1&job=2)).",
        ].join("\n"),
        web,
      ),
    ).toBe(
      [
        "Updated social post (2×).",
        "Created task Launch → Elena.",
        "Started image (2×).",
      ].join("\n"),
    );
    expect(
      withoutSokosumiLinks(
        "Updated: ([Open post](/social?projectId=p1&postId=s1)), Item B.",
        web,
      ),
    ).toBe("Updated: Item B.");
    expect(
      withoutSokosumiLinks(
        "Updated: Item A, ([Open post](/social?projectId=p1&postId=s2)).",
        web,
      ),
    ).toBe("Updated: Item A.");
    expect(
      withoutSokosumiLinks(
        "Updated: Item A, ([Open post](/social?projectId=p1&postId=s2)), Item B.",
        web,
      ),
    ).toBe("Updated: Item A, Item B.");
    expect(
      withoutSokosumiLinks(
        "Updated: ([Open post](/social?projectId=p1&postId=s1)), ([Open post](/social?projectId=p1&postId=s2)), [x.com](https://x.com/acme/status/1).",
        web,
      ),
    ).toBe("Updated: [x.com](https://x.com/acme/status/1).");
  });

  it("preserves newlines after dropped parenthesized links following colons or commas", () => {
    expect(
      withoutSokosumiLinks(
        "Saved: ([Open post](/social?projectId=p1&postId=s1))\n\nNext paragraph.",
        web,
      ),
    ).toBe("Saved\n\nNext paragraph.");
    expect(
      withoutSokosumiLinks(
        "Updated social post (2×): ([Open post](/social?projectId=p1&postId=s1)), ([Open post](/social?projectId=p1&postId=s2))\nNext line here.",
        web,
      ),
    ).toBe("Updated social post (2×)\nNext line here.");
    expect(
      withoutSokosumiLinks(
        "Updated: Item A, ([Open post](/social?projectId=p1&postId=s1))\nNext line.",
        web,
      ),
    ).toBe("Updated: Item A\nNext line.");
    expect(
      withoutSokosumiLinks(
        "Links: ([Open post](/social?projectId=p1&postId=s1))\n[Site](https://example.com)",
        web,
      ),
    ).toBe("Links\n[Site](https://example.com)");
    expect(
      withoutSokosumiLinks(
        "Saved: ([Open post](/social?projectId=p1&postId=s1))   \r\nNext line.",
        web,
      ),
    ).toBe("Saved\r\nNext line.");
  });

  it("keeps the name of what a Sokosumi link pointed at", () => {
    expect(
      withoutSokosumiLinks("Created task [Launch](/tasks/t1) → Bob.", web),
    ).toBe("Created task Launch → Bob.");
    expect(
      withoutSokosumiLinks(
        `See [the post](${web}/social?projectId=p1&postId=s1) (draft).`,
        web,
      ),
    ).toBe("See the post (draft).");
  });

  it("drops a bare address in Sokosumi", () => {
    expect(
      withoutSokosumiLinks(`It is ready: ${web}/studio?projectId=p1.`, web),
    ).toBe("It is ready:.");
  });

  it("drops a Sokosumi route Cuso put a Sokosumi address in front of", () => {
    expect(
      withoutSokosumiLinks(
        "Die Grafik liegt bereit: [Fee Clarity](https://sokosumi.com/drive/files/f1). Siehe https://www.sokosumi.com/social?projectId=p1",
        "http://localhost:3210",
      ),
    ).toBe("Die Grafik liegt bereit: Fee Clarity. Siehe");
  });

  it("keeps links that leave for somewhere else", () => {
    const text =
      "Live at [x.com](https://x.com/acme/status/1), read https://sokosumi.com/blog and [file.png](https://blob.example/file.png).";
    expect(withoutSokosumiLinks(text, web)).toBe(text);
  });

  it("leaves text that is not a link alone", () => {
    const text = "Use [brackets] and (parentheses) freely.";
    expect(withoutSokosumiLinks(text, web)).toBe(text);
  });

  it("handles escaped brackets and nested bracket/paren edge cases identically", () => {
    expect(
      withoutSokosumiLinks(
        "See [Q4 \\[draft\\] plan](/tasks/t1) and ([Open \\[v2\\]](/social?projectId=p1)).",
        web,
      ),
    ).toBe("See Q4 \\[draft\\] plan and.");
    expect(
      withoutSokosumiLinks("Nested [outer]([Open post](/social?p=1)).", web),
    ).toBe("Nested [outer].");
    expect(
      withoutSokosumiLinks(
        "Unclosed [lead \\[inner](/tasks/t1) keeps label.",
        web,
      ),
    ).toBe("Unclosed lead \\[inner keeps label.");
    expect(
      withoutSokosumiLinks("Escaped \\] stays [a\\](/tasks/t1).", web),
    ).toBe("Escaped \\] stays [a\\](/tasks/t1).");
  });

  // Thread CPU ignores OS preemption under load; sizes keep linear < 5 ms and quadratic > 3 s.
  it.each([
    ["escaped brackets", `[${"\\[Z".repeat(50_000)}`],
    ["spaces", `${"\t".repeat(100_000)}x`],
    ["open brackets", `[${"[[".repeat(50_000)}`],
    ["empty links", `[[](${"[!](!".repeat(50_000)}`],
    ["addresses", "https://a.".repeat(20_000)],
  ])("reads a long run of %s in linear time", (_, text) => {
    let result = "";
    const cpuMs = threadCpuMs(() => {
      result = withoutSokosumiLinks(text, web);
    });
    expect(cpuMs).toBeLessThan(500);
    expect(result).toBe(text);
  });
});
