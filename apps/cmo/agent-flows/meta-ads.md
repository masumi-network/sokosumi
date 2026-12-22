# Meta Ads

Meta ads are off (`META_ADS_OFFERED` in `packages/utils/src/ads.ts`). No surface offers to connect them, Core refuses a new connection, and a save adds no new `meta_ads` channel, piece or proposal: a chat save that tries is told to leave them out. Stored connections and pieces stay. The flow below applies when the flag is on.

## What Cuso does

New hires use `cmo-v38` by default. It inherits Meta ad planning from `cmo-v31`.

1. When asked for Facebook or Instagram ads, Cuso reads the Brand Brain and strategy, then uses `cmo-meta-ads` and `meta-ads` to prepare distinct Calendar drafts (`channel: "meta_ads"`). Each needs labelled copy, a button, a destination and a visual brief.
2. Tell the owner where to review the draft. Saving a brief creates no Meta objects. An approved strategy, ad budget, accessible image or video, connected account and eligible Facebook Page are required.
3. Report connected campaign results weekly. On opt-in `cmo-v39`, Core also runs a lightweight daily read-only check (`time_increment=1` over the last 8 complete UTC days; zero API calls when no active account is connected) to flag spend spikes, CPC spikes, and zero-click or zero-conversion burn in the daily report. Leave creation, launch and pausing to the owner or admin in **Results -> Ads**.

## What Core does after review

- Preview one country and language from the project's Market. Without one, use an unambiguous audience country from the Brand Brain and the plan language where possible. The site domain supplies a fallback, defaulting to US English. Show the audience before the owner commits.
- Check the chosen Page, account currency and preview revision. Upload one image or video and build the Page creative with labelled copy, a call to action and a tagged HTTPS link to the brand site.
- Create a paused traffic campaign with a daily budget, a paused ad set for a broad audience aged 18 to 65+, and a paused ad. Optimize for link clicks and bill on impressions. Save the linked IDs on the Calendar piece.
- On **Launch / Resume**, check the linked campaign, ad set, ad, creative, currency and available budget again. Activate the campaign last.

Use Ads Manager for carousels, specialized audiences, earlier campaign shells and cleanup after partial provider failures. CMO does not start incomplete packages.
