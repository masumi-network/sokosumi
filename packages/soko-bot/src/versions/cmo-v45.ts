import { cmoV44 } from "./cmo-v44.js";
import type { SokoBotVersion } from "./types.js";

/** cmo-v44 whose posts pass the faults a human reviewer found on live posts. */
export const cmoV45: SokoBotVersion = {
  ...cmoV44,
  id: "cmo-v45",
  name: "cmo-v45 · Posts that need no fix",
  createdAt: "2026-12-22",
  summary:
    "Core checks every written post for a misspelled brand name, an opening the network cuts, leaked internal plans, unsourced claims, unexplained internal names and words that contradict the visual, and Cuso fixes what it finds.",
  whatsNew: [
    "Your brand name is always spelled the way you write it.",
    "Posts keep internal plans to themselves and only state facts from your site or a linked source.",
  ],
  releaseNote:
    "I now check every post for the small mistakes that need a fix before it goes out: your name spelled right, nothing internal, no claim without a source, and an opening that fits before the network cuts it.",
  postFaultChecks: true,
  // A blind test of 30 real posts: DeepSeek 20% "would post as is", GPT-6.2 Sol at low effort 47%.
  postWriterModel: "openai/gpt-6.2-sol",
};

/** Whether a Cuso version has Core check its posts for reviewer-found faults. */
export function cmoChecksPostFaults(
  version: Pick<SokoBotVersion, "postFaultChecks"> | null | undefined,
): boolean {
  return version?.postFaultChecks === true;
}
