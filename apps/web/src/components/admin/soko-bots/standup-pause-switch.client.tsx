"use client";

import type { SokoBotAvailability } from "@sokosumi/core-client";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { setSokoBotAvailabilityAction } from "@/lib/actions/admin-soko-bots/action";

/** Pauses every organization's daily agent stand-up at once, or resumes them. */
export function StandupPauseSwitch({
  initial,
  disabled = false,
}: {
  initial: SokoBotAvailability;
  disabled?: boolean;
}) {
  const t = useTranslations("App.Admin.SokoBots.StandupSwitch");
  const router = useRouter();
  const [availability, setAvailability] = useState(initial);
  const [prevInitial, setPrevInitial] = useState(initial);
  const [pending, startTransition] = useTransition();
  const busyRef = useRef(false);

  if (
    prevInitial.disabled !== initial.disabled ||
    prevInitial.disabledReason !== initial.disabledReason ||
    prevInitial.standupPaused !== initial.standupPaused
  ) {
    setPrevInitial(initial);
    setAvailability(initial);
  }

  function toggle(standupPaused: boolean) {
    if (disabled || busyRef.current || pending) return;
    busyRef.current = true;
    startTransition(async () => {
      try {
        const result = await setSokoBotAvailabilityAction({
          input: { standupPaused },
        });
        if (!result.ok) {
          toast.error(result.error.message ?? t("error"));
          return;
        }
        setAvailability(result.value);
        toast.success(standupPaused ? t("paused") : t("resumed"));
        router.refresh();
      } catch {
        toast.error(t("error"));
      } finally {
        busyRef.current = false;
      }
    });
  }

  return (
    <div className="text-muted-foreground flex items-center gap-2 text-xs">
      <span
        aria-hidden
        className={
          availability.standupPaused
            ? "bg-muted-foreground size-1.5 rounded-full"
            : "bg-semantic-success size-1.5 rounded-full"
        }
      />
      <span>
        {availability.standupPaused ? t("statePaused") : t("stateRunning")}
      </span>
      <Button
        variant="link"
        size="sm"
        disabled={disabled}
        loading={pending}
        className="text-muted-foreground hover:text-foreground h-auto p-0 text-xs"
        onClick={() => toggle(!availability.standupPaused)}
      >
        {availability.standupPaused ? t("resume") : t("pause")}
      </Button>
    </div>
  );
}
