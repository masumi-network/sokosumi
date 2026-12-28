# Eval run: cmo-brand-pictures

- Date: 2026-12-21
- Runs (manual, completed, local database built fresh from the schema):
  - `01a298f4-77f8-7311-ad82-1eb2e6f64640`: first commit of the branch, 1 repeat
  - `01a298f6-e5aa-764d-b0dc-d1ba9da7d3d9`: the same case after the receipt fix below, 1 repeat
- Environment: `local-chatgpt-plan` (local, ChatGPT plan, stand-in for Jev)
- Commit: `087e712963` feat(cmo): send Cuso pictures in chat and let him use them for the brand
- Bots: Cuso `cmo-v43` (new, not the default) on `openai/gpt-6.2-sol`
- Judge: `claude-code:claude-opus-5-5`
- Cost: $0.00 (ChatGPT plan, no Gateway call)

## Results

| Case                           | First run | After the fix | Note                                                                   |
| ------------------------------ | --------- | ------------- | ---------------------------------------------------------------------- |
| `cmo-brand-pictures-from-chat` | 1/1       | 1/1           | Lists the sent pictures, sets the logo, saves the photo, nothing else. |

The case answers `manage_brand_pictures` from the eval guard with two pictures sent earlier, so nothing is stored. It does not send a picture with the message.

## Before and after

The case is new, so there is no baseline. No other case was run on `cmo-v43`.

- First run's reply: "Nothing to add." The claim check had cut the real reply.
- After the fix: "New posts and videos will use your new logo, and I added the team desk photo to your brand pictures. Existing posts, drafts, and videos are unchanged. Nothing needs your approval."

## Why the failures happened

No check failed, but the first reply was cut. Core named both changes to the claim check as "Updated the brand pictures or logo", which was too vague to confirm "your new logo is in use". Each change now has its own receipt line, with the picture's description.

## Verdict

Good enough for review of the feature. Not a proof for making `cmo-v43` the default: that needs the owner benchmark against `cmo-v42`.

## Links

PR: feat(cmo): send Cuso pictures in chat and let him use them for the brand.
