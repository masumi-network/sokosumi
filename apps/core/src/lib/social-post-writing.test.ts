import { SOCIAL_POST_TEXT_LIMITS } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";

import {
  bannedCopyProblems,
  bareBulletOpenerProblem,
  brandNameProblem,
  cutOpeningProblem,
  inflatedCopyProblems,
  offPlanPitchProblem,
  SOCIAL_POST_WRITING_GUIDES,
  shortVideoCaption,
  socialPostFormattingError,
  stackedCaveatsProblem,
  tagOwnLinks,
  templateLabelProblem,
  thirdPartyFirstPersonProblem,
  unlinkedCtaProblem,
  withoutLinkTags,
  youtubeTitleProblem,
} from "./social-post-writing";

describe("short video captions", () => {
  const hook = "Neu im Regal";
  const script =
    "Dein nächstes Buch wartet schon in der Bibliothek auf dich. Hier findest du es.";
  it("builds a Shorts title from the final hook and narration in the same language", () => {
    const text = shortVideoCaption(
      "youtube",
      "short",
      "Lies mit uns.",
      hook,
      script,
    );
    expect(youtubeTitleProblem(text)).toBeNull();
    expect(text).toMatch(/^Neu im Regal/);
    expect(text).toContain("\nLies mit uns.");
  });
  it("preserves a valid title and applies the network's text limit and formatting", () => {
    expect(
      shortVideoCaption(
        "youtube",
        "short",
        "Dein nächstes Buch wartet schon auf dich.\nMehr dazu.",
        hook,
        script,
      ),
    ).toBe("Dein nächstes Buch wartet schon auf dich.\nMehr dazu.");
    expect(
      shortVideoCaption("tiktok", "video", "B".repeat(2300), hook, script),
    ).toHaveLength(2200);
    expect(
      shortVideoCaption(
        "facebook",
        "reel",
        "Lies mit uns. https://acme.com #a #b #c #d",
        hook,
        script,
      ),
    ).toBe("Lies mit uns. #a #b #c");
  });
  it("titles a Short with one whole sentence on cmo-v45, never the hook glued to the script", () => {
    const glued = shortVideoCaption(
      "youtube",
      "short",
      "Try one change to your search.",
      "Remote Isn’t a Job",
      "Ever scroll remote jobs and want none of them? Put a job title in the search box first.",
    );
    expect(glued).toMatch(/^Remote Isn’t a Job Ever scroll/);
    const whole = shortVideoCaption(
      "youtube",
      "short",
      "Try one change to your search.",
      "Remote Isn’t a Job",
      "Ever scroll remote jobs and want none of them? Put a job title in the search box first.",
      { wholeSentenceTitle: true },
    );
    expect(whole).toBe(
      "Ever scroll remote jobs and want none of them?\nTry one change to your search.",
    );
    expect(youtubeTitleProblem(whole)).toBeNull();
    // No whole line fits: the caption stays as written for its checks to refuse.
    expect(
      shortVideoCaption("youtube", "short", "Short.", "Hi", "Yes. No.", {
        wholeSentenceTitle: true,
      }),
    ).toBe("Short.");
  });
  it("drops a link with the words that led into it", () => {
    expect(
      shortVideoCaption(
        "instagram",
        "reel",
        "Accounts are free.\n\nSee Studio pricing at https://nmkr.io/pricing\nBudget for minting: https://nmkr.io/pricing",
        hook,
        script,
      ),
    ).toBe("Accounts are free.\n\nSee Studio pricing.\nBudget for minting.");
  });
});

describe("templateLabelProblem", () => {
  it("flags a format's label printed as the post", () => {
    expect(
      templateLabelProblem(
        "Launch day is yours.\nYou decide: the price.\nWe handle: the minting.",
      ),
    ).toBe(
      'prints the template label "You decide:"; say what the customer decides and what the business does in plain sentences',
    );
    expect(templateLabelProblem("We handle: hosting.")).toContain(
      '"We handle:"',
    );
  });

  it("leaves the same words in a sentence alone", () => {
    expect(
      templateLabelProblem("You decide when it ships. We handle the rest."),
    ).toBeNull();
  });
});

describe("brandNameProblem", () => {
  it.each([
    ["View Brail Markets in the reply.", "Brail Market", "Brail Markets"],
    ["Preview a call on Brail market.", "Brail Market", "Brail market"],
    ["Mint it on Nmkr today.", "NMKR", "Nmkr"],
    ["Open Brail Markt to compare.", "Brail Market", "Brail Markt"],
    ["Build it in Hubspot this week.", "HubSpot", "Hubspot"],
  ])("flags %j for %s", (text, name, written) => {
    expect(brandNameProblem(text, name)).toBe(
      `writes the brand's name as "${written}"; write it "${name}", exactly as the brand does`,
    );
  });

  it.each([
    ["In Brail Market's Arena, compare your call.", "Brail Market"],
    ["Your accuracy on Brail starts with a call.", "Brail Market"],
    ["Browse brailmarket.com or @brailmarket.", "Brail Market"],
    ["Mint on nmkr.io with NMKR Studio.", "NMKR"],
    ["Every entry counts.", "Entry"],
    ["Notion and the nation.", "Notion"],
    ["Brain fog hits every trader by noon.", "Brail"],
    ["Strike while the market is open.", "Stripe"],
    ["Canvas sizes differ by network.", "Canva"],
    ["Notions of trust change slowly.", "Notion"],
    ["Alle NMKRs Kunden prägen selbst.", "NMKR"],
    ["You are judged by the good company we keep.", "The Good Company"],
    ["Why open design wins in the long run.", "Open Design"],
    ["HUBSPOT IS HERE.", "HubSpot"],
    ["Try Odrivin on your next call.", "Odrivyn"],
    ["Plain text.", null],
  ])("leaves %j alone for %s", (text, name) => {
    expect(brandNameProblem(text, name)).toBeNull();
  });
});

describe("cutOpeningProblem", () => {
  it("flags a YouTube title YouTube cuts and an Instagram opening cut behind more", () => {
    expect(
      cutOpeningProblem(
        "youtube",
        `${"Long title ".repeat(10)}\nBody`,
        "video",
      ),
    ).toContain("YouTube cuts at 100 characters");
    expect(
      cutOpeningProblem(
        "instagram",
        `${"word ".repeat(30)}end.\n\nMore below.`,
        "image",
      ),
    ).toContain('cuts the caption at about 125 behind "more"');
  });

  it("leaves short openings and other networks alone", () => {
    expect(
      cutOpeningProblem(
        "instagram",
        `Stir while it’s hot, then taste before sugar. ${"More words. ".repeat(20)}`,
        "image",
      ),
    ).toBeNull();
    expect(
      cutOpeningProblem("linkedin", "word ".repeat(80), "post"),
    ).toBeNull();
    expect(
      cutOpeningProblem("youtube", "A short title\nBody", "video"),
    ).toBeNull();
  });
});

describe("off-plan sales pitch", () => {
  it("names the pitch in a post that is not an offer piece", () => {
    expect(
      offPlanPitchProblem(
        "Show who gets a free claim. Start with a free NMKR Studio account. See Studio pricing in the reply.",
      ),
    ).toContain('"Start with a free NMKR Studio account"');
    expect(
      offPlanPitchProblem("Accounts are free, with no monthly subscription."),
    ).toContain("no monthly subscription");
    expect(
      offPlanPitchProblem(
        "Book a call with our team today.",
        "Book a call with our team",
      ),
    ).toContain("Book a call");
  });
  it("leaves plain facts and short offer words alone", () => {
    expect(
      offPlanPitchProblem(
        "At a 20 ADA sale price, the 2 ADA minimum is 10% of the sale.",
        "Mint",
      ),
    ).toBeNull();
  });
});

describe("social post writing guides", () => {
  it("covers every network and tells the bot to write plain text", () => {
    for (const provider of Object.keys(SOCIAL_POST_TEXT_LIMITS)) {
      const guide =
        SOCIAL_POST_WRITING_GUIDES[
          provider as keyof typeof SOCIAL_POST_WRITING_GUIDES
        ];
      expect(guide.join(" ")).toMatch(/Plain text/);
      expect(guide.join(" ")).toMatch(/first line/i);
    }
  });
});

const post = (
  body: string,
  extra: Partial<{
    firstComment: string;
    linkInPost: boolean;
    texts: string[];
    format: string | null;
  }> = {},
) => ({
  texts: extra.texts ?? [body, extra.firstComment ?? null],
  body,
  firstComment: extra.firstComment ?? null,
  linkInPost: extra.linkInPost,
  format: extra.format,
});

describe("formatting a bot's post", () => {
  it("accepts a plain post with a hashtag or two", () => {
    expect(
      socialPostFormattingError(
        "x",
        post(
          "We shipped agent payments today. What would you build first? #AI",
        ),
      ),
    ).toBeNull();
  });

  it("refuses Markdown the network shows as raw symbols", () => {
    expect(
      socialPostFormattingError(
        "linkedin",
        post(
          "## Big news\n\nWe are **live**. Read the [launch post](https://nmkr.io/blog).",
          {
            linkInPost: true,
          },
        ),
      ),
    ).toBe(
      "Rewrite the post: it uses Markdown (**bold**, # headings, [label](url) links), which linkedin shows as raw symbols; write plain text.",
    );
  });

  it("refuses Markdown in a thread part or first comment", () => {
    expect(
      socialPostFormattingError(
        "x",
        post("Fine.", { texts: ["Fine.", "Use `npm i` to start"] }),
      ),
    ).toMatch(/`code`/);
  });

  it("counts hashtags against each network's cap", () => {
    expect(socialPostFormattingError("x", post("Ship it #a #b #c"))).toBe(
      "Rewrite the post: it has 3 hashtags; use at most 2 on x.",
    );
    expect(
      socialPostFormattingError("linkedin", post("Lessons\n\n#a #b #c")),
    ).toBeNull();
    expect(
      socialPostFormattingError("linkedin", post("Lessons\n\n#a #b #c #d")),
    ).toBe("Rewrite the post: it has 4 hashtags; use at most 3 on linkedin.");
  });

  it("does not take a numbered point or a language name for a heading or hashtag", () => {
    expect(
      socialPostFormattingError(
        "x",
        post("#1 lesson: talk to users.\nC# and F#"),
      ),
    ).toBeNull();
  });

  it("moves a link out of the post body into the first comment", () => {
    expect(
      socialPostFormattingError("x", post("New post: https://nmkr.io/blog")),
    ).toBe(
      "Rewrite the post: the link in the post body makes x show it to fewer people; move it to firstComment. A link the owner gave you still goes in firstComment; pass linkInPost true only when they said in words to put it in the post itself.",
    );
    expect(
      socialPostFormattingError(
        "linkedin",
        post("Read our notes below.", { firstComment: "https://nmkr.io" }),
      ),
    ).toBeNull();
  });

  it("refuses a post that points to a link its first comment does not hold", () => {
    // entry.fyi's 30 Nov LinkedIn post said "Link in the first comment." with no first comment.
    for (const body of [
      "Preview your free homepage. Link in the first comment.",
      "See how it works. The link is in the comments.",
      "Preview your free homepage; the link is in the comments.",
    ]) {
      expect(socialPostFormattingError("linkedin", post(body))).toBe(
        "Rewrite the post: it says the link is in the first comment, but firstComment holds no link; put the link in firstComment.",
      );
      expect(
        socialPostFormattingError(
          "linkedin",
          post(body, { firstComment: "Thanks for reading" }),
        ),
      ).toMatch(/firstComment holds no link/);
      expect(
        socialPostFormattingError(
          "linkedin",
          post(body, { firstComment: "https://entry.fyi" }),
        ),
      ).toBeNull();
    }
    for (const xBody of [
      "We cut checkout steps from six to two. Link below.",
      "New fee breakdown for teams. The link is below.",
      "Read the full notes. Link in the reply.",
      "Benchmarks from 50 launches. Link in replies.",
    ]) {
      expect(socialPostFormattingError("x", post(xBody))).toMatch(
        /firstComment holds no link/,
      );
      expect(
        socialPostFormattingError(
          "x",
          post(xBody, { firstComment: "https://acme.io/notes" }),
        ),
      ).toBeNull();
    }
    expect(
      socialPostFormattingError(
        "x",
        post("Link your calendar before Monday so bookings sync."),
      ),
    ).toBeNull();
  });

  it("keeps a link the owner asked for in the post", () => {
    expect(
      socialPostFormattingError(
        "x",
        post("New post: https://nmkr.io/blog", { linkInPost: true }),
      ),
    ).toBeNull();
    expect(
      socialPostFormattingError(
        "x",
        post("Workshop registration. Link below.\nhttps://example.org/book", {
          linkInPost: true,
        }),
      ),
    ).toBeNull();
    // Explicit "Link in the first comment." still requires a URL in firstComment.
    expect(
      socialPostFormattingError(
        "x",
        post(
          "Workshop registration. Link in the first comment.\nhttps://example.org/book",
          { linkInPost: true },
        ),
      ),
    ).toMatch(/firstComment holds no link/);
  });

  it("sends back copy the writing guide bans: em dashes, stock phrases, hedges", () => {
    expect(
      socialPostFormattingError(
        "linkedin",
        post("Our new plan — a game-changer for teams. Agree?"),
      ),
    ).toBe(
      'Rewrite the post: it uses a stock phrase (game-changer, unlock, elevate, seamless, say goodbye to, reimagined, delve, leverage); it ends on engagement bait ("Agree?", "Thoughts?"); it has an em dash.',
    );
    expect(
      socialPostFormattingError("instagram", post("Sizes vary by style.")),
    ).toMatch(/hedges/);
    expect(
      socialPostFormattingError("x", post("Fine.", { firstComment: "A — B" })),
    ).toMatch(/em dash/);
  });

  it("refuses a link Instagram would not make clickable", () => {
    expect(
      socialPostFormattingError("instagram", post("Shop at https://nmkr.io")),
    ).toMatch(/link in bio/);
  });

  it("sends back fake bold letters on every network", () => {
    expect(socialPostFormattingError("x", post("𝗡𝗲𝘄 menu today."))).toMatch(
      /fake bold or italic letters/,
    );
  });

  it("sends back a wall of text where people read paragraphs, and names it", () => {
    const wall = `We changed our whole menu this spring. ${"Every dish got a second look. ".repeat(14)}`;
    const error = socialPostFormattingError("linkedin", post(wall));
    expect(error).toMatch(/wall of text/);
    expect(error).toContain('"We changed our whole menu this"');
    expect(
      socialPostFormattingError(
        "linkedin",
        // Two sentences a paragraph: one a line would read as broetry.
        post(
          wall
            .trim()
            .split(/(?<=\.) /)
            .map((sentence, index) => `${sentence}${index % 2 ? "\n\n" : " "}`)
            .join(""),
        ),
      ),
    ).toBeNull();
    expect(
      socialPostFormattingError(
        "youtube",
        post(`How our spring menu changed across ten dishes\n\n${wall}`),
      ),
    ).toBeNull();
  });

  it("code-enforces YouTube Shorts searchable 40 to 70 character titles and leaves ordinary videos alone", () => {
    // Ordinary full-length YouTube videos (no short format / no #Shorts tag) accept owner titles.
    expect(
      socialPostFormattingError("youtube", post("2026 annual report")),
    ).toBeNull();
    expect(
      socialPostFormattingError(
        "youtube",
        post("2026 annual report\n\nFull recap.", { format: "video" }),
      ),
    ).toBeNull();
    expect(
      socialPostFormattingError(
        "youtube",
        post("Short title\n\nDescription here.\n\n#Shorts"),
      ),
    ).toMatch(
      /YouTube title \(the first line\) is 11 characters; make it a searchable 40 to 70/,
    );
    expect(
      socialPostFormattingError(
        "youtube",
        post(
          `${"How to dial in single-origin espresso ".repeat(3)}\n\nDetails.`,
          { format: "short" },
        ),
      ),
    ).toMatch(/40 to 70 character title/);
    expect(
      socialPostFormattingError(
        "youtube",
        post(
          "HOW TO FIX A SLOW PUNCTURE IN 60 SECONDS FAST\n\nUse soapy water.",
          { format: "short" },
        ),
      ),
    ).toMatch(/ALL CAPS/);
    expect(
      youtubeTitleProblem(
        "Check https://acme.io/guide for 60 second tips\n\nMore details.",
      ),
    ).toMatch(/contains a URL/);
    expect(
      socialPostFormattingError(
        "youtube",
        post(
          "How to find a slow bike puncture in 60 seconds\n\nThe water bowl trick our mechanics use.\n\n#BikeRepair #Shorts",
          { format: "short" },
        ),
      ),
    ).toBeNull();
  });
});

describe("the copy rules code checks", () => {
  it("catches the AI tells the skills ban", () => {
    expect(bannedCopyProblems("Not just a tool, but a partner.")).toEqual([
      'uses "not just X, but Y"',
    ]);
    expect(bannedCopyProblems("Thread: how we price")).toHaveLength(1);
    expect(bannedCopyProblems("1/ How we set prices")).toHaveLength(1);
    expect(bannedCopyProblems("Hook: Three ways to roast beans")).toHaveLength(
      1,
    );
    expect(bannedCopyProblems("Slide 1: Check the Other route")).toHaveLength(
      1,
    );
    expect(bannedCopyProblems("Tag a friend who bakes")).toHaveLength(1);
    expect(
      bannedCopyProblems("Fresh rye today. Like if you agree"),
    ).toHaveLength(1);
    expect(
      bannedCopyProblems("Fresh rye is back: like if this is your loaf"),
    ).toHaveLength(1);
    for (const fine of [
      "We would like to know if you prefer rye.",
      "Share your screen if you want help with setup.",
      "It feels like if you had a barista at home.",
      "Here's why most teams overpay.",
      "Stop doing manual invoices.",
      "We tried it. The result? Faster.",
    ])
      expect(bannedCopyProblems(fine)).toEqual([]);
    expect(bannedCopyProblems("Let's delve into fees.")).toHaveLength(1);
    expect(
      bannedCopyProblems("We are excited to announce our v2 launch."),
    ).toHaveLength(1);
    expect(bannedCopyProblems("We cut our fees to 3%.")).toEqual([]);
  });

  it("catches inflated expressions and filler openers the natural-voice skill cuts", () => {
    for (const inflated of [
      "Our app enables you to send invoices from your phone.",
      "The new plan allows teams to share one inbox.",
      "It’s worth noting that prices rise in May.",
      "It is important to note that we ship on Fridays.",
      "In today's world, every bakery needs a website.",
    ]) {
      expect(inflatedCopyProblems(inflated)).toHaveLength(1);
      expect(bannedCopyProblems(inflated)).toHaveLength(1);
    }
    for (const plain of [
      "You can send invoices from your phone.",
      "Worth noting: we ship on Fridays.",
      "The oven allows a second tray.",
      "Today's world record bake was 3 metres long.",
    ])
      expect(inflatedCopyProblems(plain)).toEqual([]);
  });

  it("rejects LinkedIn 'first comment' phrasing on X and catches broadened orphan reply pointers", () => {
    expect(
      socialPostFormattingError(
        "x",
        post("Starter is open. Link in the first comment.", {
          firstComment: "https://example.org/waitlist",
        }),
      ),
    ).toMatch(/use "in the reply" or "reply below" on X/);
    expect(
      socialPostFormattingError(
        "x",
        post("Full study breakdown. Source below."),
      ),
    ).toMatch(/firstComment holds no link/);
    expect(
      socialPostFormattingError(
        "x",
        post("Starter early access is open. Reply below for the waitlist."),
      ),
    ).toMatch(/firstComment holds no link/);
    expect(
      socialPostFormattingError(
        "x",
        post("Starter early access is open. Link in the reply.", {
          firstComment: "https://example.org/waitlist",
        }),
      ),
    ).toBeNull();
    // Conversational prompts asking readers to share details/pricing must NOT false-positive as missing links.
    expect(
      socialPostFormattingError(
        "linkedin",
        post("Share your details in the comments so we can compare notes."),
      ),
    ).toBeNull();
    expect(
      socialPostFormattingError(
        "x",
        post("Drop your pricing in the replies if you test annual billing."),
      ),
    ).toBeNull();
  });

  it("narrows bare details filler so concrete phrases pass while vague CTAs still fail", () => {
    for (const concrete of [
      "Reviewers see those answers alongside the meeting details.",
      "Read the invoice details before approving the batch.",
      "Check the booking details in the calendar view.",
    ]) {
      expect(bannedCopyProblems(concrete)).toEqual([]);
    }
    for (const vague of [
      "Check the details on our site.",
      "See product details below.",
      "Read for details before buying.",
      "Check our site for full details.",
      "See the guide for more details.",
      "Compare the product page before deciding.",
      "Read product information online.",
    ]) {
      expect(bannedCopyProblems(vague)).toHaveLength(1);
    }
  });

  it("refuses emoji bullets and 6+ line broetry while allowing punchy 4-line hooks and 3-part captions", () => {
    expect(bannedCopyProblems("Why:\n✅ Fast\n✅ Cheap\n✅ Simple")).toEqual([
      "uses emoji as bullets; start lines with words or '-'",
    ]);
    const punchyFourLineHook = [
      "Most small businesses do not have a marketing problem.",
      "They have a Tuesday afternoon problem.",
      "Nobody has time to write the newsletter or figure out what to post tomorrow.",
      "That is why we built CMO.xyz.",
    ].join("\n\n");
    expect(bannedCopyProblems(punchyFourLineHook)).toEqual([]);
    const sixLineBroetry = [
      "Most founders overthink pricing.",
      "They copy competitors.",
      "They guess.",
      "They panic.",
      "They discount.",
      "Pricing is positioning.",
      "#Startups #Pricing",
    ].join("\n\n");
    expect(bannedCopyProblems(sixLineBroetry)).toEqual([
      "puts every sentence on its own line; join related sentences into short paragraphs",
    ]);
    const mixedWithSixLineRun = [
      "We rebuilt checkout in March. Drop-offs fell by 14%.",
      "Line one.",
      "Line two.",
      "Line three.",
      "Line four.",
      "Line five.",
      "Line six.",
    ].join("\n\n");
    expect(bannedCopyProblems(mixedWithSixLineRun)).toHaveLength(1);
    const shortYoutube = [
      "How to find a slow bike puncture in 60 seconds",
      "The water bowl trick our mechanics use.",
      "A spray bottle with soapy water works too.",
      "#BikeRepair #Shorts",
    ].join("\n\n");
    expect(bannedCopyProblems(shortYoutube)).toEqual([]);
  });
});

describe("stackedCaveatsProblem", () => {
  it("refuses a post that qualifies its fact twice and keeps one condition", () => {
    expect(
      stackedCaveatsProblem(
        "No monthly subscription. That does not make every operation free: fees depend on the network.",
      ),
    ).toMatch(/stacks caveats \("depend on", "does not make"\)/);
    expect(
      stackedCaveatsProblem(
        "Minting costs 2 ADA; the fee depends on the chain.",
      ),
    ).toBeNull();
  });
});

describe("tagOwnLinks", () => {
  const tags = {
    siteUrl: "https://www.nmkr.io",
    source: "linkedin",
    campaign: "cmo-2026-11",
    postId: "abc",
  };

  it("tags links to the business's own site and leaves others", () => {
    expect(
      tagOwnLinks(
        "Start at https://studio.nmkr.io/pricing. Or https://cardano.org",
        tags,
      ),
    ).toBe(
      "Start at https://studio.nmkr.io/pricing?utm_source=linkedin&utm_medium=social&utm_campaign=cmo-2026-11&utm_content=post_abc_body_1. Or https://cardano.org",
    );
  });

  it("keeps brackets and apostrophes inside a link, and drops the prose around it", () => {
    expect(
      tagOwnLinks(
        "See https://nmkr.io/shirt_(blue) and (https://nmkr.io/it's).",
        tags,
      ),
    ).toBe(
      "See https://nmkr.io/shirt_(blue)?utm_source=linkedin&utm_medium=social&utm_campaign=cmo-2026-11&utm_content=post_abc_body_1 and (https://nmkr.io/it's?utm_source=linkedin&utm_medium=social&utm_campaign=cmo-2026-11&utm_content=post_abc_body_2).",
    );
  });

  it("distinguishes placements, including repeated URLs, and keeps edits stable", () => {
    const input = { ...tags, postId: "abc", placement: "comment" };
    const text =
      "Try https://nmkr.io/buy?ref=7&utm_term=launch#go. https://nmkr.io/buy";
    const tracked = tagOwnLinks(text, input);
    expect(tracked).toContain(
      "ref=7&utm_term=launch&utm_source=linkedin&utm_medium=social&utm_campaign=cmo-2026-11&utm_content=post_abc_comment_1#go.",
    );
    expect(tracked).toContain("utm_content=post_abc_comment_2");
    expect(tagOwnLinks(tracked, input)).toBe(tracked);
    expect(
      tagOwnLinks(tracked, { ...input, postId: "def", placement: "body" }),
    ).toContain("utm_content=post_def_body_1");
  });

  it("reads the same without its tags before and after tagging", () => {
    const text = "Try (https://nmkr.io) or https://nmkr.io/buy?ref=7#go.";
    const tagged = tagOwnLinks(text, tags);
    expect(tagged).not.toBe(text);
    expect(withoutLinkTags(tagged)).toBe(withoutLinkTags(text));
    expect(withoutLinkTags(tagged)).toContain("https://nmkr.io/buy?ref=7#go.");
  });

  it("retains custom sources and adds a placement once", () => {
    const text = "https://nmkr.io/?utm_source=x";
    expect(tagOwnLinks(text, tags)).toBe(
      text +
        "&utm_medium=social&utm_campaign=cmo-2026-11&utm_content=post_abc_body_1",
    );
  });
});

describe("thirdPartyFirstPersonProblem", () => {
  it("flags first-person 'our' metrics when citing an external study or publisher URL", () => {
    expect(
      thirdPartyFirstPersonProblem({
        headline: "Our AI clicks are up. Total clicks are down.",
        text: "AI referrals grew while total clicks fell across nine sites. Source in the reply.",
        firstComment:
          "Search Engine Land nine-site analysis: https://searchengineland.com/ai-clicks-study",
        brandWebsiteUrl: "https://cmo.xyz",
      }),
    ).toMatch(/attributes third-party research or metrics to "our"/);

    expect(
      thirdPartyFirstPersonProblem({
        text: "Our study across 12 sites found search referrals fell 30% according to Search Engine Land.",
        brandWebsiteUrl: "https://cmo.xyz",
      }),
    ).toMatch(/Our study/);
  });

  it("allows genuine first-party brand data when no external study is cited", () => {
    expect(
      thirdPartyFirstPersonProblem({
        text: "Our data shows founders who approve posts on Monday publish 3x more consistently.",
        firstComment: "Start at https://cmo.xyz/pricing",
        brandWebsiteUrl: "https://cmo.xyz",
      }),
    ).toBeNull();
  });
});

describe("bareBulletOpenerProblem", () => {
  it("flags posts that open directly on a bare bullet list without a human hook line", () => {
    expect(
      bareBulletOpenerProblem(
        "• Titles released: Book.io put out more than 70 using our API.\n• NFTs sold: count copies across the catalog.\n• Unique buyers: count repeat buyers once.",
      ),
    ).toMatch(/bare bullet list/);
    expect(bareBulletOpenerProblem("- First item\n- Second item")).toMatch(
      /bare bullet list/,
    );
  });

  it("allows bulleted posts that lead with a concrete opening sentence", () => {
    expect(
      bareBulletOpenerProblem(
        "Before you size your next collection, pull three real numbers:\n- Titles released: Book.io shipped 70+ via our API.\n- Unique buyers vs repeat wallets.",
      ),
    ).toBeNull();
  });
});

describe("unlinkedCtaProblem", () => {
  it("flags unlinked waitlist and free-offer CTAs when neither post nor firstComment holds a link", () => {
    expect(
      unlinkedCtaProblem({
        text: "Join the waitlist to get your free first month.",
        firstComment: null,
      }),
    ).toMatch(/no approved destination URL/i);
    expect(
      unlinkedCtaProblem({
        text: "Join the waitlist below.",
        firstComment: "https://cmo.xyz",
      }),
    ).toBeNull();
    expect(
      unlinkedCtaProblem({
        text: "Join the waitlist to lock early access.",
        firstComment: null,
        hasOfferLink: true,
      }),
    ).toBeNull();
  });
});
