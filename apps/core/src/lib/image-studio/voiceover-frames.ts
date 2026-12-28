import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type ShortVideoEditInput,
  type SpokenWord,
  spokenInCut,
  type TalkingVideoEditPlan,
} from "./talking-video-edit";
import type { FrameFailure } from "./talking-video-review";
import { renderVoiceoverCards, type VoiceoverCard } from "./voiceover-cards";
import {
  spokenNumbers,
  statLabelFits,
  transcriptBeat,
  voiceoverCard,
} from "./voiceover-story";

export async function writeVoiceoverFrames({
  dir,
  plan,
  words,
  pictures,
  files,
  storyboard,
  endCard,
  failures,
}: {
  dir: string;
  plan: TalkingVideoEditPlan;
  words: readonly SpokenWord[];
  pictures: ShortVideoEditInput["pictures"];
  files: string[];
  storyboard: NonNullable<ShortVideoEditInput["storyboard"]>;
  endCard: ShortVideoEditInput["endCard"];
  failures: FrameFailure[];
}): Promise<void> {
  const { story, colors, brandName } = storyboard;
  const pending: { file: string; card: VoiceoverCard }[] = [];
  const repair = failures.length > 0;
  const needed = (index: number) =>
    !repair || failures.some((f) => f.beat === index + 1);
  for (const [index, cut] of plan.cuts.entries()) {
    if (!needed(index)) continue;
    const line =
      index === 0 && plan.kinetic
        ? plan.kinetic.opening
        : spokenInCut(words, cut);
    const stored = story.beats[index];
    const beat =
      repair ||
      !stored ||
      story.beats.length !== plan.cuts.length ||
      (stored.kind === "stat" && !statLabelFits(stored.detail, line))
        ? transcriptBeat(line, index)
        : stored;
    const card = await voiceoverCard(beat, pictures);
    cut.art = {
      text: [card.kicker, card.title, card.detail].filter(Boolean).join(" / "),
    };
    if (beat.kind === "stat") {
      const [number] = spokenNumbers(beat.title);
      const at = words.find(
        (w) =>
          w.start >= cut.start &&
          w.start < cut.end &&
          number &&
          spokenNumbers(w.text).includes(number),
      );
      const frames = at ? Math.round((at.start - cut.start) * 30) : 0;
      if (frames > 0 && frames < Math.floor((cut.end - cut.start) * 30)) {
        const file = "lead-" + index + ".png";
        cut.art.lead = { file, frames, text: card.detail };
        pending.push({
          file,
          card: {
            kind: "stat",
            title: "",
            kicker: card.kicker,
            detail: card.detail,
          },
        });
      }
    }
    pending.push({ file: files[index]!, card });
  }
  if (needed(plan.cuts.length)) {
    const logo = endCard?.logo;
    const title = brandName || endCard?.text || story.cta;
    const detail = repair || title === story.cta ? "" : story.cta;
    if (plan.kinetic)
      plan.kinetic.closing = [title, detail].filter(Boolean).join(" / ");
    pending.push({
      file: "logo.png",
      card: {
        kind: "end",
        title,
        detail,
        kicker: "",
        image: !repair && logo?.length ? logo : undefined,
        dark: endCard?.dark,
      },
    });
  }
  const frames = await renderVoiceoverCards(
    pending.map((p) => p.card),
    colors,
  );
  await Promise.all(
    pending.map(({ file }, i) => writeFile(path.join(dir, file), frames[i]!)),
  );
}
