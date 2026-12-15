import { describe, expect, it } from "vitest";
import { checkOwnerEmail } from "./owner-email";

const facts = {
  business: "Acme",
  postsPerMonth: 12,
  networks: ["LinkedIn", "Instagram"],
  firstDue: "Thursday 18 December",
};

const good = {
  subject: "Your first month for Acme is ready to make",
  body: "Hi Sam,\n\nI planned 12 posts for LinkedIn and Instagram. Pick a plan and I start making them today.\n\nCuso",
};

describe("checkOwnerEmail", () => {
  it("passes a short email in CMO's words with only the facts' numbers", () => {
    expect(checkOwnerEmail(good, facts)).toEqual({ ok: true });
  });

  it("refuses over 150 words", () => {
    const body = Array.from({ length: 151 }, () => "word").join(" ");
    expect(checkOwnerEmail({ ...good, body }, facts)).toEqual({
      ok: false,
      reason: expect.stringContaining("151 words"),
    });
    const fits = Array.from({ length: 150 }, () => "word").join(" ");
    expect(checkOwnerEmail({ ...good, body: fits }, facts)).toEqual({
      ok: true,
    });
  });

  it.each([
    "Your posts wait in Sokosumi.",
    "I saved them in Content Studio.",
    "The image studio has them.",
    "Your Soko Bot made these.",
    "Your AI coworkers check them first.",
    "Ask your Coworkers to help.",
  ])("refuses Sokosumi or its features: %s", (line) => {
    const result = checkOwnerEmail({ ...good, body: line }, facts);
    expect(result.ok).toBe(false);
  });

  it("allows the owner's own colleagues", () => {
    expect(
      checkOwnerEmail(
        { ...good, body: "Share the plan with your coworkers. Cuso" },
        facts,
      ),
    ).toEqual({ ok: true });
  });

  it("refuses an em dash, in the subject too", () => {
    expect(
      checkOwnerEmail({ ...good, subject: "Ready — almost" }, facts).ok,
    ).toBe(false);
    expect(checkOwnerEmail({ ...good, body: "Ready—almost" }, facts)).toEqual({
      ok: false,
      reason: expect.stringContaining("dash"),
    });
  });

  it.each([
    "Open https://app.cmo.xyz to pick.",
    "Go to www.cmo.xyz now.",
    "[Pick a plan](/checkout)",
    "Write to mailto:sam@acme.com",
    "Open app.cmo.xyz/strategy to pick.",
    "Write to sam@acme.com.",
  ])("refuses a link: %s", (line) => {
    expect(checkOwnerEmail({ ...good, body: line }, facts)).toEqual({
      ok: false,
      reason: expect.stringContaining("link"),
    });
  });

  it("names the business by its own domain from the facts", () => {
    expect(
      checkOwnerEmail(
        { ...good, body: "Your plan for Cal.com is ready. Cuso" },
        { business: "cal.com" },
      ),
    ).toEqual({ ok: true });
    // With a path it is an address again, even on the business's domain.
    expect(
      checkOwnerEmail(
        { ...good, body: "See cal.com/pricing for the plans. Cuso" },
        { business: "cal.com" },
      ).ok,
    ).toBe(false);
  });

  it("reads a number with thousands separators as the fact it is", () => {
    const views = { views: 1840, reach: "12,500 people" };
    for (const body of ["1,840 views", "1.840 views", "12500 people"])
      expect(checkOwnerEmail({ ...good, body }, views)).toEqual({ ok: true });
    expect(checkOwnerEmail({ ...good, body: "18.4 views" }, views).ok).toBe(
      false,
    );
  });

  it("asks to leave an unknown number out, not to spell it", () => {
    expect(
      checkOwnerEmail({ ...good, body: "I planned 15 posts." }, facts),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining("leave any other number out"),
    });
  });

  it("refuses a number that is not in the facts", () => {
    expect(
      checkOwnerEmail({ ...good, body: "I planned 15 posts for you." }, facts),
    ).toEqual({ ok: false, reason: expect.stringContaining("15") });
    expect(
      checkOwnerEmail({ ...good, subject: "3 ideas for Acme" }, facts).ok,
    ).toBe(false);
  });

  it("allows numbers written inside fact strings", () => {
    expect(
      checkOwnerEmail(
        { ...good, body: "The first post goes out Thursday 18 December." },
        facts,
      ),
    ).toEqual({ ok: true });
  });

  it("refuses an empty subject or body", () => {
    expect(checkOwnerEmail({ ...good, subject: "  " }, facts).ok).toBe(false);
    expect(checkOwnerEmail({ ...good, body: "" }, facts).ok).toBe(false);
  });
});
