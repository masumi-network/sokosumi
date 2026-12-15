import { describe, expect, it } from "vitest";
import { parseResultSummary } from "./job-result-summary";

const tweet = (i: number) => ({
  type: "tweet",
  id: String(i),
  url: `https://x.com/a/status/${i}`,
  text: `tweet ${i}`,
  createdAt: "Thu Dec 10 14:47:00 +0000 2026",
  likeCount: 6,
  replyCount: 3,
  viewCount: 351,
  quoteCount: 9,
});

describe("parseResultSummary", () => {
  it("unwraps an envelope and picks the list inside data", () => {
    const raw = JSON.stringify({
      status: "success",
      code: 0,
      msg: "success",
      data: { pin_tweet: null, tweets: [tweet(1), tweet(2)] },
    });
    const s = parseResultSummary(raw);
    expect(s?.kind).toBe("list");
    if (s?.kind !== "list") return;
    expect(s.label).toBe("Tweets");
    expect(s.total).toBe(2);
    expect(s.items[0]).toMatchObject({
      title: "tweet 1",
      url: "https://x.com/a/status/1",
      date: "Thu Dec 10 14:47:00 +0000 2026",
    });
    expect(s.items[0].counts).toEqual([
      { label: "likes", value: 6 },
      { label: "replies", value: 3 },
      { label: "views", value: 351 },
    ]);
  });

  it("picks the largest array of objects", () => {
    const s = parseResultSummary(
      JSON.stringify({ a: [{ name: "x" }], b: [{ name: "y" }, { name: "z" }] }),
    );
    expect(s).toMatchObject({ kind: "list", label: "B", total: 2 });
  });

  it("handles a bare array and rejects unsafe links", () => {
    const s = parseResultSummary(
      JSON.stringify([{ title: "t", link: "javascript:alert(1)" }]),
    );
    expect(s).toMatchObject({ kind: "list", label: "Items" });
    if (s?.kind === "list") expect(s.items[0].url).toBeNull();
  });

  it("falls back to scalar fields and skips nested objects", () => {
    const s = parseResultSummary(
      '{"kind":"timeout","httpStatus":504,"x":{"a":1}}',
    );
    expect(s).toMatchObject({ kind: "fields" });
    if (s?.kind === "fields") {
      expect(s.fields).toEqual([
        { key: "kind", label: "Kind", value: "timeout", long: false },
        { key: "httpStatus", label: "Http status", value: "504", long: false },
      ]);
    }
  });

  it("keeps scalar fields next to the list", () => {
    const s = parseResultSummary(
      JSON.stringify({
        summary: "# Report\nbody",
        sources: [{ url: "https://a.io" }],
      }),
    );
    expect(s).toMatchObject({ kind: "list", label: "Sources" });
    expect(s?.fields).toEqual([
      { key: "summary", label: "Summary", value: "# Report\nbody", long: true },
    ]);
  });

  it("does not unwrap when a meta key sits next to real data", () => {
    const s = parseResultSummary(
      JSON.stringify({ status: "active", name: "Acme", result: { score: 1 } }),
    );
    expect(s).toMatchObject({ kind: "fields" });
    expect(s?.fields.map((f) => f.key)).toEqual(["status", "name"]);
  });

  it("titles rows with no known keys from their scalar fields", () => {
    const s = parseResultSummary(JSON.stringify([{ id: 1, price: 3 }]));
    if (s?.kind !== "list") throw new Error("expected list");
    expect(s.items[0].title).toBe("Id: 1 · Price: 3");
  });

  it("returns null for non-JSON and non-object JSON", () => {
    expect(parseResultSummary("# Markdown result")).toBeNull();
    expect(parseResultSummary("{not json")).toBeNull();
    expect(parseResultSummary("123")).toBeNull();
    expect(parseResultSummary("[1,2,3]")).toBeNull();
    expect(parseResultSummary("{}")).toBeNull();
  });

  it("copes with huge input", () => {
    const raw = JSON.stringify({
      data: { tweets: Array.from({ length: 2000 }, (_, i) => tweet(i)) },
    });
    const s = parseResultSummary(raw);
    expect(s?.kind).toBe("list");
    if (s?.kind === "list") {
      expect(s.total).toBe(2000);
      expect(s.items.length).toBe(500);
    }
    expect(parseResultSummary(`[${"1,".repeat(6_000_000)}1]`)).toBeNull();
  });
});
