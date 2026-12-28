# A/B tests in Core

Use the [shared admission adapter](../apps/core/src/lib/experiments/allocation.ts) and [comparison service](../apps/core/src/lib/experiments/comparison.ts) for new product rollouts. Each surface owns its execution, authorization, evidence and outcome definition. Core chooses one release per assignment. Keep the existing execution path as the default. Never run both arms on a live request.

## Configure an allocation

Core reads `EXPERIMENT_ROLLOUTS` as a JSON object keyed by versioned surface and `EXPERIMENT_ASSIGNMENT_KEY` as a server-only random key of at least 32 characters. Neither setting is required. A missing key, invalid surface configuration or unknown release leaves the product on its normal path. Never expose the key to workers, browsers, analytics or logs.

This example enrolls 10% of newly eligible workspaces. Half receive A and half B. Both arms use the control release for an A/A check.

```json
{
  "seo.full.plan.v1": {
    "test": "plan-aa",
    "epoch": 1,
    "enrollmentBps": 1000,
    "candidateBps": 5000,
    "candidate": "baseline"
  }
}
```

Record a new test name before changing the candidate to `candidate`. Deploy compatible worker code first. Use a new epoch when changing traffic percentages. One basis point is 0.01%. The two keyed draws are independent. Changing the share does not resample saved decisions, including those outside the test. Setting enrollment to zero closes new enrollment and retains existing assignments. Removing the surface disables routing for fresh requests. Previously approved tasks keep their frozen packet. No automated promotion is enabled.

## Add a product

1. Define an `ExperimentAdapter<Context>` for one decision point. Give it a unique, versioned surface, an allowlist of immutable release IDs, a control release, a measurement window, and time and cost limits relative to control. Version the surface when changing the meaning of its metric. A release must map to reviewed application code or a pinned build. Do not execute arbitrary model names, URLs or code from settings.
2. Pick the unit before dispatch. Shared changes need a workspace or project. An isolated generation can use a session. Keep users who share a result in the same arm. Check consent, authorization, prior requests, explicit version pins and compatibility before assignment.
3. At trusted admission call `assignExperiment` in the same serializable transaction as the native request. Implement `previous` against durable records scoped by environment, surface, test and unit. Save the returned assignment with the native job, including the first request ID and decisions outside the test. Load the frozen job on retry. Only forward validated release metadata to the worker. Avoid a second randomizer.
4. Save the actual release and provider model, input and output artifact references, dependencies, attempt and lifecycle times in the authorized product store. Record fallbacks separately. Keep original permissions, expiry and billing. A missing artifact must not erase the assignment.
5. Link feedback, revisions and external observations by native run ID. Deduplicate source events, retain event time and preserve the original verification evidence. Supply one `IndexOutcome` per index request to `compareExperiment`. Derive maturity from acceptance time and the fixed window. Treat unmeasured cost and undelivered results as null. Exclude only units outside the test. Use the [shared response schema](../apps/core/src/schemas/experiment.schema.ts) on the product's authorized admin route.
6. Cover concurrent assignment, replay, excluded traffic, explicit overrides, missing results, late observations, paid-call uniqueness and rollback. Validate A/A traffic and measurement coverage before exposing a different release. Keep tests that can influence each other's primary outcome mutually exclusive until a joint protocol is available.

For Cuso, bind the decision before classification and carry it through the sandbox and follow-up turns. A possible outcome is a verified project goal with no reversal within the observation window. For Studio, decide before routing and preserve the arm through every generation retry. Count use of the specific asset revision. Votes alone should never define the enrolled population. These are integration examples. Neither product routes live traffic through this adapter yet.

## SEO implementation

[SEO admission](../apps/core/src/lib/seo/experiment.ts) covers individual human-requested, cost-plus full audits. The serializable admission transaction saves workspace assignment in the analysis request. Its `seoExperiment` packet is included in the existing worker start comparison against the approved request. Internal decision and evidence fields survive indexing selection and are excluded from that packet. The experiment cannot change price, scope or the packet length limit.

[Outcome capture](../apps/core/src/services/seo-experiment-outcomes.ts) links a subsequent comparable page-rule check to the original material finding. A closed major or critical issue on an action counts once per workspace within 28 days, including when another issue on the same action remains open. Feedback or a task's completion cannot substitute for an observed pass. The original observation, later check, action and rule identify the evidence. No recheck is automatically purchased.

The admin billing response compares visible index audits across all dates, independent of the current list page and period. Assigned, delivered and failed counts include pending cohorts. Verification, p95 time to first report import and mean reconciled index-audit operating cost use mature cohorts. Missing deliveries rank last. If fewer than 95% were delivered the p95 is unknown. A missing settlement makes mean cost unknown. A zero denominator makes the ratio unknown. The current advisory limits are 1.10 for time and 1.05 for cost.

Do not infer a winner from these descriptive measures. An archived or deleted audit is outside the admin scope. Links to the original decision last only as long as the native records. Attributable follow-up costs, actual-exposure reconciliation, allocation diagnostics, predeclared statistical intervals and independent retention of assignment tombstones need separate support before automated decisions.

## Interpreting Admin results

Use the shared comparison table for each product. The adapter supplies the verified outcome label and the explanation of the window, time source and cost scope. SEO displays the first audit per workspace in the billing tab. A run label shows the assigned release. Confirmed use requires the matching worker release marker in the settled timeline. Missing markers can mean the planner did not run, detail was disabled or the timeline was sampled. Keep those workspaces in their original group. Check this discrepancy before drawing conclusions.

If the worker packet would exceed its existing limit, Core records a first decision outside the test and sends the original request. A later oversized audit from an already assigned workspace keeps its index decision and sends the original request without a release override. No user request can choose a release. Active audit records define the current reporting population. Before increasing enrollment, measure admission lookup latency and serialization retries with realistic history. Add a dedicated indexed assignment store if the JSON lookup becomes too expensive.

## Default adapter contract

Use one versioned surface for each independently routed decision. An adapter may implement a successful project goal, a published asset revision or another verifiable event. It maps native events to the same comparison inputs. The following examples are integration targets. Only SEO is wired today.

| Product        | Unit and release pin                                     | Outcome and supporting evidence                                                                                                                                                            |
| -------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cuso           | Workspace and resolved bot version before classification | Confirmed intent completion with turn, tool, approval and reversal references. Retain the requested and returned model.                                                                    |
| Content Studio | Project and router version at generation admission       | Use of a specific approved asset revision within seven days. Link generation, feedback edits, export or publication and campaign observations. Replace the session split on enrolled work. |
| SEO            | Workspace and plan release on the first eligible audit   | Rechecked material fix within 28 days. Keep the report, action, original finding and comparable later observation linked.                                                                  |

Use the same event identity for source retries and a new revision for corrections. Store optional raw data in its product under the original access rules. Permission checks, retention, billing and visibility remain independent of a version's assignment. Product teams own the event capture. A missing follow-up is unknown evidence and cannot be counted as verified.
