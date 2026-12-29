import { describe, expect, it } from "vitest";

import {
  renderCmoApprovalRequestEmail,
  renderCmoMonthReadyEmail,
  renderCmoPostTodayEmail,
  renderCusoAskEmail,
  renderCusoFixedReplyEmail,
  renderCusoLowCreditsEmail,
  renderCusoReplyEmail,
  renderEmailCodeEmail,
} from "../index.js";

/**
 * Every email CMO sends wears the shell approved in SOKD-763. The expected
 * values are the spec's, written out rather than read from the theme.
 */

const APP = "https://app.cmo.xyz";
const SETTINGS_URL = `${APP}/settings?project=p-1`;
const ASSET = `${APP}/email`;

const IRIS = "#ff51ff";
const INK = "#0c0c0c";
const GREEN = "#00d43b";
const YELLOW = "#ffd300";

const lowCredits = (locale: string) =>
  renderCusoLowCreditsEmail({
    actionUrl: SETTINGS_URL,
    businessName: "acme.com",
    credits: 120,
    cusoName: "Cuso",
    locale,
    nextGrantAt: new Date("2027-01-01T00:00:00.000Z"),
    recipientName: "Maya",
  });

type Render = (locale: string) => Promise<{ html: string }>;

interface Staged {
  name: string;
  pill: string;
  dot: string;
  pose: "friendly" | "pointing" | "done";
  render: Render;
}

const STAGED: Staged[] = [
  {
    name: "sign-in code",
    pill: "Your code",
    dot: GREEN,
    pose: "friendly",
    render: (locale) =>
      renderEmailCodeEmail({
        brand: "cmo",
        code: "482913",
        expiresInMinutes: 10,
        locale,
      }),
  },
  {
    name: "low credits",
    pill: "Needs you",
    dot: YELLOW,
    pose: "pointing",
    render: lowCredits,
  },
  {
    name: "month ready",
    pill: "Month ready",
    dot: GREEN,
    pose: "done",
    render: (locale) =>
      renderCmoMonthReadyEmail({
        actionUrl: `${APP}/calendar?project=p-1`,
        businessName: "acme.com",
        cusoName: "Cuso",
        locale,
        readyCount: 42,
      }),
  },
  {
    name: "posts to share today",
    pill: "To post today",
    dot: YELLOW,
    pose: "pointing",
    render: (locale) =>
      renderCmoPostTodayEmail({
        actionUrl: `${APP}/?project=p-1`,
        businessName: "acme.com",
        locale,
        posts: [
          { network: "X", time: "12:20", title: "Why we ship on Fridays" },
          { network: "Instagram", time: "18:30", title: "Behind the bar" },
        ],
        unsubscribeUrl: `${APP}/unsubscribe?token=t&about=posts`,
      }),
  },
  {
    name: "approval request",
    pill: "Needs you",
    dot: YELLOW,
    pose: "pointing",
    render: (locale) =>
      renderCmoApprovalRequestEmail({
        actionUrl: `${APP}/callbacks/approve?token=t`,
        businessName: "acme.com",
        expiresInMinutes: 15,
        item: "approve_draft",
        locale,
      }),
  },
  {
    name: "strategy ask",
    pill: "Needs you",
    dot: YELLOW,
    pose: "pointing",
    render: (locale) =>
      renderCusoAskEmail({
        kind: "strategy",
        appUrl: `${APP}/strategy?project=p-1`,
        business: "Acme",
        locale,
      }),
  },
  {
    name: "drafts ask",
    pill: "Needs you",
    dot: YELLOW,
    pose: "pointing",
    render: (locale) =>
      renderCusoAskEmail({
        kind: "drafts",
        appUrl: `${APP}/calendar?project=p-1`,
        business: "Acme",
        count: 3,
        locale,
      }),
  },
  ...(
    [
      "unknownSender",
      "unverifiedMail",
      "noCuso",
      "inviteOnly",
      "chooseBusiness",
    ] as const
  ).map(
    (kind): Staged => ({
      name: `fixed reply: ${kind}`,
      pill: "New from Cuso",
      dot: GREEN,
      pose: "friendly",
      render: (locale) =>
        renderCusoFixedReplyEmail(
          kind === "chooseBusiness"
            ? {
                kind,
                appUrl: `${APP}/`,
                businesses: ["Acme (acme.com)", "Harbor (harbor.io)"],
                locale,
              }
            : { kind, appUrl: `${APP}/`, locale },
        ),
    }),
  ),
];

const reply: Render = (locale) =>
  renderCusoReplyEmail({
    answer: "Done. It goes out on Thursday.",
    appUrl: `${APP}/chat?project=p-1`,
    locale,
  });

const EVERY_EMAIL = [...STAGED, { name: "reply", render: reply }];

/** The elements carrying a shell class, to count what an email shows. */
function count(html: string, className: string): number {
  return html.match(new RegExp(`class="${className}[ "]`, "g"))?.length ?? 0;
}

describe("the CMO shell", () => {
  it.each(EVERY_EMAIL)("frames $name in one thin line", async ({ render }) => {
    const { html } = await render("en");

    expect(html).toMatch(
      new RegExp(
        `class="sk-card"[^>]*border:1px solid ${INK};border-radius:6px`,
      ),
    );
    expect(html).not.toContain("box-shadow");
    expect(html).not.toContain("sk-spine");
    expect(html).not.toContain("border-radius:16px");
  });

  it.each(EVERY_EMAIL)(
    "leads $name with the lockup, black on light and white on dark",
    async ({ render }) => {
      const { html } = await render("en");

      for (const file of ["logo-stacked-black", "logo-stacked-white"]) {
        expect(html).toMatch(
          new RegExp(
            `<img alt="CMO.XYZ"[^>]*height="46"[^>]*src="${ASSET}/${file}.png"[^>]*width="121"`,
          ),
        );
      }
      expect(html).toMatch(/class="sk-logo-dark"[^>]*display:none/);
      expect(html).toContain(".sk-logo-light { display: none !important; }");
    },
  );

  it.each(EVERY_EMAIL)(
    "names and links nothing of Sokosumi in $name",
    async ({ render }) => {
      for (const locale of ["en", "de", "es"]) {
        const { html } = await render(locale);

        expect(html).not.toMatch(/sokosumi/i);
        expect(html).not.toContain("blob.vercel-storage");
      }
    },
  );

  it.each(EVERY_EMAIL)("signs $name off as CMO.XYZ", async ({ render }) => {
    const { html } = await render("en");

    expect(html).toMatch(
      /<a[^>]*href="https:\/\/cmo\.xyz"[^>]*>cmo\.xyz<\/a> · Sumico, Inc\./,
    );
  });

  it.each(EVERY_EMAIL)(
    "turns $name dark with the client",
    async ({ render }) => {
      const { html } = await render("en");

      expect(html).toContain(
        "fonts.googleapis.com/css2?family=Dela+Gothic+One",
      );
      expect(html).toContain(
        ".sk-card { background-color: #0c0c0c !important; border-color: rgba(255,255,255,0.45) !important; }",
      );
      expect(html).toContain(
        ".sk-page { background-color: #171717 !important;",
      );
      expect(html).toContain(
        ".sk-stage { background-color: #d141d1 !important;",
      );
    },
  );

  it.each(STAGED)(
    "puts Cuso on his stage for $name: $pill, $pose",
    async ({ render, pill, dot, pose }) => {
      const { html } = await render("en");

      expect(html).toMatch(
        new RegExp(`class="sk-stage[^"]*"[^>]*background-color:${IRIS}`),
      );
      expect(html).toMatch(
        new RegExp(`class="sk-dot"[^>]*background-color:${dot}`),
      );
      expect(html).toContain(`>${pill}<`);
      expect(html).toContain(`src="${ASSET}/cuso-${pose}-stage.png"`);
    },
  );

  it("shows at most one heading and one action button", async () => {
    for (const { render } of EVERY_EMAIL) {
      const { html } = await render("en");

      expect(html.match(/<h1/g)?.length ?? 0).toBeLessThanOrEqual(1);
      expect(count(html, "sk-button")).toBeLessThanOrEqual(1);
    }
  });

  it("builds the button's Iris shadow from table cells", async () => {
    const { html } = await lowCredits("en");

    expect(count(html, "sk-button")).toBe(1);
    // The right strip and the three cells under the button.
    expect(
      html.match(
        new RegExp(`<td[^>]*style="[^"]*background-color:${IRIS}`, "g"),
      ),
    ).toHaveLength(4);
    expect(html).toContain("→");
  });

  it("offers the reply panel only where a reply answers Cuso", async () => {
    const panel =
      /<strong>Reply to this email<\/strong> to answer Cuso\. Your reply shows up in your chat with him\./;
    const answerable = [
      await reply("en"),
      await renderCusoFixedReplyEmail({
        kind: "chooseBusiness",
        appUrl: `${APP}/`,
        businesses: ["Acme (acme.com)"],
      }),
    ];
    for (const { html } of answerable) {
      expect(html).toMatch(panel);
    }
    for (const { name, render } of STAGED) {
      if (name === "fixed reply: chooseBusiness") continue;
      const { html } = await render("en");
      expect(html).not.toMatch(panel);
    }
  });
});

describe("Outlook on Windows", () => {
  it("keeps the button's room and never falls back to a serif", async () => {
    const { html } = await lowCredits("en");

    // Outlook drops a link's padding and, behind a web font, picks Times.
    expect(html).toContain("mso-padding-alt:11px 20px");
    expect(html).toMatch(
      /<!--\[if mso\]><style>[^<]*h1 \{ font-family: "Arial Black"[^<]*<\/style><!\[endif\]-->/,
    );
  });
});

describe("Cuso's reply in a thread", () => {
  it("is compact: no stage, no heading, no button", async () => {
    const { html } = await reply("en");

    expect(html).not.toContain('class="sk-stage');
    expect(html).not.toContain("-stage.png");
    expect(html).not.toContain("<h1");
    expect(count(html, "sk-button")).toBe(0);
  });

  it("puts his words beside his Peach avatar", async () => {
    const { html } = await reply("en");

    expect(html).toMatch(
      new RegExp(
        `<img alt="Cuso"[^>]*src="${APP}/cuso/face-512.png"[^>]*#ffc8f0`,
      ),
    );
    expect(html).toContain("Done. It goes out on Thursday.");
  });
});

describe("the CMO sign-in code", () => {
  it("shows the code large in a lined panel, with nothing to press", async () => {
    const { html } = await renderEmailCodeEmail({
      brand: "cmo",
      code: "482913",
      expiresInMinutes: 10,
      locale: "en",
    });

    expect(html).toMatch(/font-size:40px[^>]*font-weight:700[^>]*>482913</);
    expect(html).toContain("tabular-nums");
    expect(count(html, "sk-button")).toBe(0);
  });
});

describe("the morning list of posts to share", () => {
  it("links to the page that stops these emails", async () => {
    const { html } = await renderCmoPostTodayEmail({
      actionUrl: `${APP}/?project=p-1`,
      businessName: "acme.com",
      locale: "en",
      posts: [{ network: "X", time: "12:20", title: "Why we ship" }],
      unsubscribeUrl: `${APP}/unsubscribe?token=t&about=posts`,
    });

    expect(html).toMatch(
      /href="https:\/\/app\.cmo\.xyz\/unsubscribe\?token=t[^"]*"[^>]*>Stop these morning emails</,
    );
  });
});

describe("a Cuso's low credits", () => {
  it("states the credits left and the next plan credits as facts", async () => {
    const { html } = await lowCredits("en");

    expect(html).toMatch(/>Credits left<[\s\S]*?>120</);
    expect(html).toMatch(/>Next plan credits<[\s\S]*?>January 1, 2027</);
  });

  it("states no next grant when none is coming", async () => {
    const { html } = await renderCusoLowCreditsEmail({
      actionUrl: SETTINGS_URL,
      businessName: "acme.com",
      credits: 12,
      cusoName: "Cuso",
      locale: "en",
      nextGrantAt: null,
    });

    expect(html).not.toContain("Next plan credits");
  });

  it.each([
    ["en", "Cuso for acme.com is low on credits"],
    ["de", "Cuso für acme.com hat nur noch wenige Credits"],
    ["es", "Cuso de acme.com tiene pocos créditos"],
  ])("leads the subject with the point (%s)", async (locale, subject) => {
    const rendered = await lowCredits(locale);

    expect(rendered).toMatchObject({ subject });
  });

  it.each([
    ["en", "You get this because you work with Cuso for acme.com."],
    [
      "de",
      "Du bekommst diese E-Mail, weil du mit Cuso für acme.com arbeitest.",
    ],
    ["es", "Recibes este correo porque trabajas con Cuso para acme.com."],
  ])("says why it came and offers no setting (%s)", async (locale, why) => {
    const { html } = await lowCredits(locale);

    expect(html).toContain(why);
    // The button, the address to paste and cmo.xyz: nothing else to press.
    expect(
      [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((match) => match[1]),
    ).toEqual([SETTINGS_URL, SETTINGS_URL, "https://cmo.xyz"]);
  });
});

describe("Cuso's ask", () => {
  it("offers one button, then a reply for changes, said once", async () => {
    const { html, text } = await renderCusoAskEmail({
      kind: "strategy",
      appUrl: `${APP}/strategy?project=p-1`,
      business: "Acme",
      locale: "en",
    });

    expect(count(html, "sk-button")).toBe(1);
    expect(html).toContain("Your strategy for Acme is ready</h1>");
    expect(text.match(/Reply to this email/g)).toHaveLength(1);
    expect(text).toMatch(
      /Want something changed first\? Reply to this email and Cuso answers in your\s+chat\./,
    );
    expect(text).not.toContain("→");
    // The dot and the button's shadow cells are drawing, not words.
    expect(text).toMatch(/^Needs you/);
    expect(text).not.toMatch(/\n[ \u00a0]+\n/);
  });
});
