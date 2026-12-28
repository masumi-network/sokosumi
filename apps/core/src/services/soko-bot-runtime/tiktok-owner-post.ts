/**
 * TikTok takes a video only with its creator's consent for that video, so in
 * CMO the owner's post is the approval and goes out at once (`approveCmoDraft`).
 * Cuso reads this on every TikTok draft he lists, so he never tells an owner
 * to look for an Approve button or a posting time that does not exist.
 */
export const TIKTOK_OWNER_POSTS =
  "TikTok needs the owner's consent for each video, so this draft has no Approve button and no posting time. The owner opens it, chooses comments, Duet and Stitch, ticks the confirmations and presses Post to TikTok: it goes out at once. The planned day only suggests when to press it; nothing else is needed.";

/** Adds `howItGoesOut` to a CMO TikTok post waiting for the owner. */
export function withTikTokOwnerPost<
  Post extends { provider: string; status: string },
>(post: Post, cmo: boolean): Post | (Post & { howItGoesOut: string }) {
  return cmo && post.provider === "tiktok" && post.status === "NEEDS_APPROVAL"
    ? { ...post, howItGoesOut: TIKTOK_OWNER_POSTS }
    : post;
}
