"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";

import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { updateSokoBotProactiveAction } from "@/lib/actions/soko-bot/action";
import type { MeetingPrepSettings } from "@/lib/soko-bot/chat-state";
import { useSokoBotTargetId } from "../soko-bot-target";

export const RESEARCH_CREDIT_CHOICES = [20, 50, 100] as const;
type ResearchCredits = (typeof RESEARCH_CREDIT_CHOICES)[number];

type MeetingPatch = {
  meetingPrepInBrief?: boolean;
  meetingGuestResearch?: boolean;
  meetingResearchCredits?: ResearchCredits;
};

/**
 * Saves one meeting setting. The brief switch shows its new value at once
 * and goes back on failure. Research and its budget spend credits, so they
 * keep the saved value until Core confirms.
 */
function useMeetingPrep(initial: MeetingPrepSettings) {
  const t = useTranslations("App.SokoBot.Meetings");
  const botId = useSokoBotTargetId();
  const [settings, setSettings] = useState(initial);
  const [savedInitial, setSavedInitial] = useState(initial);
  const [isPending, startTransition] = useTransition();
  // A fresh read from the server wins over what this card remembers.
  if (
    savedInitial.inBrief !== initial.inBrief ||
    savedInitial.guestResearch !== initial.guestResearch ||
    savedInitial.researchCredits !== initial.researchCredits
  ) {
    setSavedInitial(initial);
    setSettings(initial);
  }

  function save(
    patch: MeetingPatch,
    next: Partial<MeetingPrepSettings>,
    optimistic: boolean,
  ) {
    const before = settings;
    if (optimistic) setSettings({ ...before, ...next });
    startTransition(async () => {
      const result = await updateSokoBotProactiveAction({
        input: patch,
        botId,
      }).catch(() => null);
      if (!result?.ok) {
        setSettings(before);
        toast.error(result?.error.message ?? t("error"));
        return;
      }
      if (!optimistic) setSettings((current) => ({ ...current, ...next }));
    });
  }

  return {
    settings,
    isPending,
    setInBrief: (inBrief: boolean) =>
      save({ meetingPrepInBrief: inBrief }, { inBrief }, true),
    setGuestResearch: (guestResearch: boolean) =>
      save({ meetingGuestResearch: guestResearch }, { guestResearch }, false),
    setResearchCredits: (researchCredits: ResearchCredits) =>
      save(
        { meetingResearchCredits: researchCredits },
        { researchCredits },
        false,
      ),
  };
}

/** Meeting prep in the daily brief and the credits guest research may spend. */
export function MeetingsCard({ initial }: { initial: MeetingPrepSettings }) {
  const t = useTranslations("App.SokoBot.Meetings");
  const briefId = useId();
  const researchId = useId();
  const budgetId = useId();
  const {
    settings,
    isPending,
    setInBrief,
    setGuestResearch,
    setResearchCredits,
  } = useMeetingPrep(initial);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <Label htmlFor={briefId} className="text-sm font-medium">
            {t("brief")}
          </Label>
          <p className="text-muted-foreground text-xs">{t("briefDesc")}</p>
        </div>
        <Switch
          id={briefId}
          checked={settings.inBrief}
          disabled={isPending}
          onCheckedChange={setInBrief}
        />
      </div>
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <Label htmlFor={researchId} className="text-sm font-medium">
              {t("research")}
            </Label>
            <p className="text-muted-foreground text-xs">{t("researchDesc")}</p>
          </div>
          <Switch
            id={researchId}
            checked={settings.guestResearch}
            disabled={isPending}
            onCheckedChange={setGuestResearch}
          />
        </div>
        {settings.guestResearch && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <span id={budgetId} className="text-muted-foreground text-xs">
              {t("budget")}
            </span>
            <ToggleGroup
              aria-labelledby={budgetId}
              disabled={isPending}
              type="single"
              value={String(settings.researchCredits)}
              onValueChange={(value) => {
                // Clicking the selected budget again would clear it; keep it.
                const next = RESEARCH_CREDIT_CHOICES.find(
                  (credits) => String(credits) === value,
                );
                if (next) setResearchCredits(next);
              }}
            >
              {RESEARCH_CREDIT_CHOICES.map((credits) => (
                <ToggleGroupItem key={credits} value={String(credits)}>
                  {credits}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        )}
      </div>
    </div>
  );
}
