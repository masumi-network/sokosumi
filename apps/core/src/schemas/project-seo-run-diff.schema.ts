import { z } from "@hono/zod-openapi";

import { dateTimeSchema } from "@/helpers/datetime";
import { seoAuditPlanStepSchema } from "./seo-audit-plan.schema";
import { SEO_MAX_PAGES } from "./seo-page.schema";

/** Rows of each kind a check diff lists. The counts cover all of them. */
export const SEO_RUN_DIFF_ITEMS = 5;

const device = z.union([z.enum(["mobile", "desktop"]), z.null()]);
const count = z.number().int().nonnegative();
const linkCounts = z.object({ from: count, to: count }).nullable();
const issueCount = z.union([count, z.null()]);

/** One issue: a rule on a page. The device is set only where the rule failed on one device. */
const issue = z.object({
  rowId: z.string(),
  title: z.string(),
  pageUrl: z.string(),
  device,
  severity: z.enum(["critical", "major", "minor"]),
});
const issues = z.array(issue).max(SEO_RUN_DIFF_ITEMS);

/** What a check changed against the latest earlier check of the same kind on the same selected pages. */
export const seoRunDiffSchema = z
  .object({
    from: dateTimeSchema,
    to: dateTimeSchema,
    /** False where the two checks cannot be compared: every list is empty and `reason` says why. */
    comparable: z.boolean(),
    /** Another Market, another rulebook, or two checks that share no selected page they both read. */
    reason: z.enum(["market", "rulebook", "pages"]).optional(),
    /** Set where the two checks did not both read every selected page: the comparison covers only the `compared` pages both read. */
    pages: z.object({ compared: count, selected: count }).optional(),
    /** Set where the rulebook changed: only the rules both checks tested are compared, `other` rules only one tested. */
    rulebookChange: z.object({ compared: count, other: count }).optional(),
    /** What the later report measured for the first step of the earlier plan. */
    previousPlan: seoAuditPlanStepSchema
      .pick({ action: true, nextCheck: true })
      .extend({
        status: z.enum([
          "cleared",
          "still_open",
          "partial",
          "unmeasured",
          "ranks_up",
          "ranks_down",
          "ranks_mixed",
          "ranks_stable",
        ]),
      })
      .optional(),
    new: issues,
    newCount: count,
    fixed: issues,
    fixedCount: count,
    stillOpen: issues,
    stillOpenCount: count,
    /** Recommendations of the later check whose every cited issue is new, and earlier ones whose every cited issue the later check found fixed. Absent where not comparable. */
    actions: z.object({ newCount: count, solvedCount: count }).optional(),
    /** Issues of the earlier check whose rule the later check did not read again on every device. They are not fixed. */
    notCheckedAgain: count,
    /** Issues of the later check whose rule the earlier check did not read. They are not new. */
    notCheckedBefore: count,
    numbers: z.object({
      /** The issues of each check that this comparison reads: the lists and the two counts add up to them. Null where not comparable. */
      issues: z.object({ from: issueCount, to: issueCount }),
      /** Position moves beyond the noise band on the selected pages, drops first. */
      moves: z
        .array(
          z.object({
            keyword: z.string(),
            pageUrl: z.string(),
            device,
            from: z.number(),
            to: z.number(),
          }),
        )
        .max(SEO_RUN_DIFF_ITEMS),
      moveCount: count,
      /** Counts from two distinct measurements of the same selected page. */
      pageLinks: z
        .array(
          z.object({
            pageUrl: z.string().url(),
            backlinks: linkCounts,
            referringDomains: linkCounts,
          }),
        )
        .max(SEO_MAX_PAGES)
        .optional(),
    }),
  })
  .openapi("ProjectSeoRunDiff");

export type SeoRunDiff = z.infer<typeof seoRunDiffSchema>;
