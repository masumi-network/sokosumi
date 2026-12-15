# Google Ads

## What Cuso does

1. Plans phrase match Search ads for buying searches and competitor comparisons. The owner approves a monthly budget and launches each ad from Calendar.
2. During the weekly review, Core checks enabled Search campaigns linked to the approved strategy. It reads the last seven complete days of spend, impressions, clicks and conversions, including up to 200 search terms and 200 keywords per campaign ordered by cost.
3. Cuso reports spend per conversion and per qualified lead when Google measures them. Cuso can also read pending changes with `list_ad_campaigns`. An unavailable account supplies no evidence.
4. Today shows decisions that need attention. Results shows the review, including applied and dismissed changes. Only an owner or admin can apply a change.
5. Daily (opt-in `cmo-v39`): when an active Google Ads account is connected (zero API calls otherwise), Core compares yesterday's complete UTC day against the prior 7 active days (at least 3 active prior days) for spend spikes, CPC spikes, and zero-click or zero-conversion burn. Any alert lands in the daily packet; Cuso reports exact numbers in `report_update` and directs the owner to review or pause in **Results -> Ads** without mutating live campaigns.

## How Core selects changes

- Suggest up to five exact negative keywords for paid searches with no conversions. Look for five clicks, a day's budget spent, or wording that suggests another intent such as a job search.
- Suggest up to three keyword pauses after at least ten clicks, a day's budget spent and no conversions. Keep at least one keyword enabled.
- For a campaign with a Maximize Clicks ceiling, ten or more clicks, at least a day's budget spent and no conversions, suggest lowering the ceiling by at most 10%.

Each proposal expires after seven days or when replaced. Apply rechecks the live evidence, account currency, daily budget and combined campaign budgets. Dismiss records the decision locally. Neither action raises budgets. Cuso cannot approve changes or import offline leads from a CRM.
