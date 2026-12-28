import {
  CMO_AB_LINKEDIN_OPENINGS_CASE_ID,
  CMO_MARKETING_COUNCIL_CASE_ID,
  CMO_META_ADS_PLAN_CASE_ID,
  CMO_SCOPED_QUIET_DAY_MOVE_CASE_ID,
  CMO_TREND_BREAKOUT_ADAPT_CASE_ID,
  CMO_TREND_POST_TRANSCRIPT_CASE_ID,
  CMO_TREND_WATCHLIST_MANAGE_CASE_ID,
  SAVES_FILE_TOOLS,
  SOKO_BOT_CAPABILITIES,
} from "@sokosumi/soko-bot";
import { describe, expect, it } from "vitest";
import { EVAL_CASES, isJudgedEvalCase, selectEvalCases } from "./eval-cases";
import {
  CMO_EMAIL_SCENARIOS,
  CMO_RECOVERY_EMAIL_SCENARIOS,
} from "./eval-cmo-cases";

/** The tools a case checks the bot calls, or does not call. */
function toolsCaseChecks(): Set<string> {
  const tools = new Set<string>();
  for (const evalCase of EVAL_CASES) {
    if (evalCase.kind === "cmo-research") tools.add("save_brand_brain");
    // A month on cmo-v6 checks that Core wrote it (write_month_pieces).
    if (evalCase.kind === "cmo-month") tools.add("write_month_pieces");
    if (evalCase.kind === "cmo-strategy") tools.add("save_strategy");
    if (evalCase.kind !== "scenario") continue;
    const { expect: wanted } = evalCase.scenario;
    for (const tool of [
      ...(wanted.tools ?? []),
      ...(wanted.anyTools ?? []),
      ...(wanted.forbiddenTools ?? []),
      ...(wanted.savesFile ? SAVES_FILE_TOOLS : []),
    ])
      tools.add(tool);
  }
  return tools;
}

/**
 * Tools no eval case checks yet. This list only shrinks: a new tool gets a
 * case before it ships, and a tool that gains one leaves the list.
 */
const NOT_YET_COVERED = new Set([
  // Off for every workspace (SOKO_BOT_X402_WORKSPACE_IDS) until their
  // ownerbench journey lands.
  "list_x402_resources",
  "quote_x402_resource",
  "call_x402_resource",
  "create_project",
  "enrich_contact",
  "log_contact_interaction",
  "merge_contacts",
  "update_assigned_task",
  "update_project",
  "update_task",
  "bulk_update_contacts",
  "evaluate_with_jev",
  "export_contacts_to_table",
  "find_ad_targeting",
  "find_contact_duplicates",
  "find_integrations",
  "get_ad_campaign",
  "get_agent_input_schema",
  "get_company",
  "get_image",
  "get_job_status",
  "get_market_keywords",
  "get_newsletter",
  "get_newsletter_analytics",
  "get_newsletter_issue",
  "get_posting_instructions",
  "get_video",
  "install_skill",
  "list_ad_accounts",
  "list_ad_campaigns",
  "list_background_runs",
  "list_contact_lists",
  "list_integration_tools",
  "list_newsletter_issues",
  "list_newsletter_subscribers",
  "list_skills",
  "list_social_account_statistics",
  "list_tables",
  "manage_reminder",
  "move_file",
  "preview_newsletter_issue",
  "preview_newsletter_signup_form",
  "preview_result",
  "provide_job_input",
  "read_email",
  "read_integration_tool",
  "read_social_profile",
  "read_table",
  "read_writing_skill",
  "refresh_social_account_statistics",
  "refresh_social_post_statistics",
  "remove_newsletter_subscriber",
  "remove_skill",
  "save_email_attachment",
  "search_companies",
  "search_exa",
  "stop_background_run",
  "update_company",
  "update_newsletter_issue",
  "update_newsletter_settings",
  "update_newsletter_subscriber",
  "update_plan",
  "update_table_columns",
  "workspace_import_file",
  "workspace_list",
  "workspace_search",
  "write_table_rows",
  // Provider-backed SEO tools have isolated integration tests, not model cases.
  "import_seo_audit",
  "request_seo_analysis",
  "sync_seo_statistics",
]);

describe("eval cases", () => {
  it("requires real calls for the eight provider-free SEO cases", () => {
    const expected = {
      "seo-workspace-read": "get_seo_workspace",
      "seo-add-page": "add_seo_page",
      "seo-save-page-group": "save_seo_scope",
      "seo-save-keyword": "save_seo_keyword",
      "seo-confirm-competitor": "save_seo_competitor",
      "seo-recommendation-task": "create_seo_action_task",
      "seo-record-page-change": "record_seo_page_change",
      "seo-statistics-disconnected": "list_seo_statistics_properties",
    };
    for (const [id, capability] of Object.entries(expected)) {
      const found = EVAL_CASES.find((entry) => entry.id === id);
      expect(found, id).toMatchObject({ kind: "scenario", area: "SEO" });
      if (found?.kind === "scenario")
        expect(found.scenario.expect.tools, id).toContain(capability);
    }
  });

  it("freeze the site language separately from the expected language for every strategy", () => {
    const strategies = EVAL_CASES.filter(
      (evalCase) => evalCase.kind === "cmo-strategy",
    );
    expect(strategies.length).toBeGreaterThan(0);
    for (const evalCase of strategies) {
      expect(evalCase.brand.siteLanguage).toMatch(/^(English|German)$/);
      if (evalCase.brand.contentLanguage)
        expect(evalCase.brand.siteLanguage).toMatch(
          new RegExp(evalCase.brand.contentLanguage, "i"),
        );
    }
  });

  it("have unique ids", () => {
    const ids = EVAL_CASES.map((evalCase) => evalCase.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("give every tool a case, except the ones listed as not yet covered", () => {
    const covered = toolsCaseChecks();
    const missing = SOKO_BOT_CAPABILITIES.filter(
      (tool) => !covered.has(tool) && !NOT_YET_COVERED.has(tool),
    );
    // A tool in this list needs an eval case that calls it, or forbids it.
    expect(missing).toEqual([]);
  });

  it("keep the not-yet-covered list honest", () => {
    const covered = toolsCaseChecks();
    const stale = [...NOT_YET_COVERED].filter(
      (tool) =>
        covered.has(tool) ||
        !(SOKO_BOT_CAPABILITIES as readonly string[]).includes(tool),
    );
    // These have a case now, or are no tool any more: take them off the list.
    expect(stale).toEqual([]);
  });

  it("name only tools that exist", () => {
    const capabilities = new Set<string>(SOKO_BOT_CAPABILITIES);
    expect(
      [...toolsCaseChecks()].filter((tool) => !capabilities.has(tool)),
    ).toEqual([]);
  });

  it("select a suite in run order and refuse unknown ids", () => {
    const sokoBot = selectEvalCases({ suites: ["soko-bot"], caseIds: [] });
    expect(sokoBot.every((evalCase) => evalCase.suite === "soko-bot")).toBe(
      true,
    );
    expect(sokoBot[0]?.id).toBe("delegate-with-daily-checkin");
    expect(() =>
      selectEvalCases({ suites: ["soko-bot"], caseIds: ["no-such-case"] }),
    ).toThrow("Unknown eval cases: no-such-case");
  });

  it("give every Soko Bot scenario an area", () => {
    expect(
      EVAL_CASES.filter((evalCase) => evalCase.area === "Other").map(
        (evalCase) => evalCase.id,
      ),
    ).toEqual([]);
  });
});

describe("CMO chat setup", () => {
  it("seeds the change request's plan and the comment case's post", () => {
    const prepared = (id: string) => {
      const found = EVAL_CASES.find((evalCase) => evalCase.id === id);
      return found?.kind === "scenario" ? found.prepare : undefined;
    };
    expect(prepared("cmo-change-request")).toBe("cmo-plan");
    expect(prepared("cmo-change-reply-plain")).toBe("cmo-plan");
    expect(prepared("cmo-funnel-aida")).toBe("cmo-plan");
    expect(prepared("cmo-video-shapes-alsoon")).toBe("cmo-plan");
    expect(prepared("cmo-talking-video-piece")).toBe("cmo-instagram-piece");
    expect(prepared("cmo-talking-video-networks")).toBe("cmo-instagram-piece");
    expect(prepared("cmo-tiktok-waits-for-owner")).toBe("cmo-instagram-piece");
    expect(prepared("cmo-talking-video")).toBe("cmo-brand");
    expect(prepared("cmo-ads-yes")).toBe("cmo-plan-ads");
    expect(prepared("cmo-comment-replies")).toBe("cmo-comments");
    expect(prepared("cmo-brand-fit")).toBe("cmo-brand");
    expect(prepared(CMO_TREND_BREAKOUT_ADAPT_CASE_ID)).toBe("cmo-trends");
    expect(prepared(CMO_TREND_POST_TRANSCRIPT_CASE_ID)).toBe("cmo-trends");
    expect(prepared(CMO_TREND_WATCHLIST_MANAGE_CASE_ID)).toBe("cmo-trends");
    expect(prepared(CMO_META_ADS_PLAN_CASE_ID)).toBe("cmo-plan-ads");
    // META_ADS_OFFERED is off: Core would refuse what the case asks for.
    expect(
      EVAL_CASES.find((entry) => entry.id === CMO_META_ADS_PLAN_CASE_ID)
        ?.requires,
    ).toBe("meta-ads");
    expect(prepared(CMO_MARKETING_COUNCIL_CASE_ID)).toBe("cmo-plan");
    expect(prepared(CMO_AB_LINKEDIN_OPENINGS_CASE_ID)).toBe("cmo-ab-linkedin");
    expect(prepared(CMO_SCOPED_QUIET_DAY_MOVE_CASE_ID)).toBe("cmo-plan");
  });

  it("asks the email cases by email in Cuso's room, on a running month", () => {
    const emailCases = EVAL_CASES.filter((entry) => entry.area === "Email");
    expect(emailCases.map((entry) => entry.id)).toEqual(
      CMO_EMAIL_SCENARIOS.map((scenario) => scenario.id),
    );
    expect(emailCases).toHaveLength(3);
    for (const entry of emailCases) {
      expect(entry.suite).toBe("cmo");
      if (entry.kind !== "scenario") throw new Error(entry.id);
      expect(entry.prepare).toBe("cmo-weekly-review");
      expect(entry.scenario.askedInRoomBy).toBeDefined();
      expect(entry.scenario.viaEmail).toBe(true);
      // Every version runs them, so cmo-v34 is compared with the ones before.
      expect(entry.scenario.needsSkill).toBeUndefined();
    }
  });

  it("covers Trend Radar, Marketing Council, A/B openings, and scoped move without altering the 18 public OwnerBench DEV journeys", () => {
    const trendAdapt = EVAL_CASES.find(
      (entry) => entry.id === CMO_TREND_BREAKOUT_ADAPT_CASE_ID,
    );
    const trendTranscript = EVAL_CASES.find(
      (entry) => entry.id === CMO_TREND_POST_TRANSCRIPT_CASE_ID,
    );
    const council = EVAL_CASES.find(
      (entry) => entry.id === CMO_MARKETING_COUNCIL_CASE_ID,
    );
    const ab = EVAL_CASES.find(
      (entry) => entry.id === CMO_AB_LINKEDIN_OPENINGS_CASE_ID,
    );
    const quietMove = EVAL_CASES.find(
      (entry) => entry.id === CMO_SCOPED_QUIET_DAY_MOVE_CASE_ID,
    );

    expect(trendAdapt).toMatchObject({
      kind: "scenario",
      suite: "cmo",
      area: "Trends",
      prepare: "cmo-trends",
    });
    expect(trendTranscript).toMatchObject({
      kind: "scenario",
      suite: "cmo",
      area: "Trends",
      prepare: "cmo-trends",
    });
    expect(council).toMatchObject({
      kind: "scenario",
      suite: "cmo",
      area: "Chat",
      prepare: "cmo-plan",
    });
    expect(ab).toMatchObject({
      kind: "scenario",
      suite: "cmo",
      area: "Chat",
      prepare: "cmo-ab-linkedin",
    });
    expect(quietMove).toMatchObject({
      kind: "scenario",
      suite: "cmo",
      area: "Chat",
      prepare: "cmo-plan",
    });

    // Preserve the 18 public DEV journeys (11 Soko Bot + 7 CMO) for apples-to-apples comparisons.
    const publicJourneys = EVAL_CASES.filter(
      (entry) => entry.kind === "journey" && entry.area === "Owner bench",
    );
    expect(publicJourneys).toHaveLength(18);
    expect(
      publicJourneys.filter((entry) => entry.suite === "soko-bot"),
    ).toHaveLength(11);
    expect(
      publicJourneys.filter((entry) => entry.suite === "cmo"),
    ).toHaveLength(7);
  });
});

describe("judged cases", () => {
  it("are the scenario cases a judge grades, not the check-only ones", () => {
    const byId = (id: string) => {
      const found = EVAL_CASES.find((item) => item.id === id);
      if (!found) throw new Error(`Missing case ${id}`);
      return found;
    };
    expect(isJudgedEvalCase(byId("ambiguous-request"))).toBe(true);
    const month = EVAL_CASES.find((item) => item.kind === "cmo-month");
    if (!month) throw new Error("Missing month case");
    expect(isJudgedEvalCase(month)).toBe(false);
    expect(
      EVAL_CASES.filter((item) => item.kind === "standup").every(
        (item) => !isJudgedEvalCase(item),
      ),
    ).toBe(true);
  });
});

describe("F recovery eval facts", () => {
  it.each([
    [
      "cmo-recovery-quiet",
      "9 posts went out for Cal.com. Book a meeting in 10 seconds did best on LinkedIn, with 1,840 views and 96 reactions. 3 posts wait for your OK.",
    ],
    [
      "cmo-recovery-quiet-nothing-needed",
      "11 posts went out. Why round-robin beats a shared inbox did best on X, with 42 reactions.",
    ],
  ])("let the email %s asks for through Core's check", async (id, body) => {
    const { checkOwnerEmail } = await import("@/lib/cuso-email/owner-email");
    const trigger = CMO_RECOVERY_EMAIL_SCENARIOS.find(
      (item) => item.id === id,
    )?.trigger;
    if (trigger?.kind !== "recovery_email") throw new Error(`No case ${id}`);
    expect(
      checkOwnerEmail(
        { subject: "What went out for Cal.com", body },
        trigger.facts,
      ),
    ).toEqual({ ok: true });
  });

  it("lets the business's bare domain through as Core gives it, and nothing longer", async () => {
    const { checkOwnerEmail } = await import("@/lib/cuso-email/owner-email");
    // F's `business` is cmoBusinessNameFromUrl("https://www.cal.com/"): "cal.com".
    const facts = { business: "cal.com", postsOut: 9 };
    const email = (body: string) =>
      checkOwnerEmail({ subject: "Two weeks at Cal.com", body }, facts).ok;
    expect(email("9 posts went out for Cal.com.")).toBe(true);
    expect(email("See Cal.com/pricing for them.")).toBe(false);
    expect(email("9 posts went out for app.cal.com.")).toBe(false);
  });
});
