"use client";

import {
  avatarCodeSchema,
  formatAvatarCode,
  randomAvatarLook,
} from "@sokosumi/soko-bot";
import { ArrowLeft } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  useCallback,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import { CHAT_MOBILE_COMPOSER_SAFE_AREA_PB } from "@/app/chat/components/chat-mobile-tab-registry";
import { BotFace, botFaceSeed } from "@/components/soko-bot/bot-face";
import { LiveBotAvatarLazy } from "@/components/soko-bot/lazy-live-bot-avatar.client";
import {
  SOKO_BOT_SETUP_FRAME_CLASS,
  SokoBotSetupHeader,
  SokoBotSetupSteps,
} from "@/components/soko-bot/setup-steps";
import { Button } from "@/components/ui/button";
import { FormErrorText } from "@/components/ui/form";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { useSokoBotCreatingBody } from "@/hooks/effects/use-soko-bot-creating-body";
import { createSokoBotAction } from "@/lib/actions/soko-bot/action";
import { getDefaultTimezone } from "@/lib/schedules/timezones";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { cn } from "@/lib/utils";
import { setupAssistantConnectPath } from "@/lib/workspace-gate";

import { openNewSokoBotRoom } from "./open-new-soko-bot-room";

/** Loaded when the picture step is mounted: it carries the 16 traced animals. */
const AvatarStudio = dynamic(
  () =>
    import("./avatar-studio.client").then((m) => ({
      default: function LoadedAvatarStudio({
        studioRef,
        ...props
      }: ComponentProps<typeof m.AvatarStudio> & {
        studioRef?: Ref<HTMLDivElement>;
      }) {
        return (
          <div ref={studioRef} className="contents">
            <m.AvatarStudio {...props} />
          </div>
        );
      },
    })),
  { ssr: false, loading: () => <div className="bg-muted h-96 rounded-xl" /> },
);

/**
 * The picture step's name and look live in the URL, so a reload or the
 * phone's back and forward gestures land on a step with the name still in it.
 */
const SETUP_PARAMS = {
  step: parseAsStringLiteral(["picture"]),
  name: parseAsString,
  look: parseAsString,
};

/** The create action's own name limit. */
const NAME_MAX = 80;

/** A URL value the create action would accept, else null. */
function validName(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed && trimmed.length <= NAME_MAX ? trimmed : null;
}

function validLook(value: string | null): string | null {
  return value && avatarCodeSchema.safeParse(value).success ? value : null;
}

/**
 * First visit, in steps: a name, a picture, then (on the setup page) mail and
 * calendar. Core upserts on the user, so this also reactivates an archived bot.
 */
export function CreateState({
  paidByOrganization,
  secondaryAction,
  onCreated,
}: {
  paidByOrganization: boolean;
  /** Shown under the submit button, e.g. "Later" in the first-run flow. */
  secondaryAction?: ReactNode;
  /**
   * Takes over once the bot and its room exist, instead of the reveal and
   * the jump to chat.
   */
  onCreated?: () => void;
}) {
  const t = useTranslations("App.SokoBot.Create");
  const tChat = useTranslations("App.SokoBot.Chat");
  const router = useRouter();
  const nameId = useId();
  const [params, setParams] = useQueryStates(SETUP_PARAMS);
  // On the picture step the URL is the record: Back, edit, Forward shows the
  // name and look that were pushed, as a reload would.
  const pictureName = validName(params.name);
  const avatarCode = validLook(params.look);
  // The editable draft on the name step.
  const [name, setName] = useState(pictureName ?? "");
  // Spaces pass the native `required` check, so say what is missing here.
  const [blank, setBlank] = useState(false);
  // Generated on the client when entering the picture step so SSR stays
  // deterministic; kept here so Back and Continue keep the look picked.
  const lastLook = useRef(avatarCode);
  // True once this flow pushed the picture entry, so its Back can pop it.
  const ownsPictureEntry = useRef(false);
  // True once the lazy-loaded AvatarStudio chunk has mounted its preview.
  const [studioReady, setStudioReady] = useState(false);
  // More details scrolls the big preview away, so the pinned bar shows a small one.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const handleStudioRef = useCallback((node: HTMLDivElement | null) => {
    setStudioReady(node !== null);
  }, []);
  const [isPending, startTransition] = useTransition();
  const [created, setCreated] = useState<{
    name: string;
    avatarCode: string | null;
    imageUrl: string | null;
    orbSeed: string;
  } | null>(null);
  const step =
    params.step === "picture" && pictureName && avatarCode ? "picture" : "name";
  const nameInputRef = useRef<HTMLInputElement>(null);
  const pictureHeadingRef = useRef<HTMLHeadingElement>(null);
  // Each step hides the form that held focus, so move it into the new step,
  // also when the browser's history changes the step.
  useFocusWhen(nameInputRef, step === "name");
  useFocusWhen(pictureHeadingRef, step === "picture");

  // Hide the mobile tab bar for the whole flow, as the first-run setup does:
  // it covered Create, and a tap there left the flow. A body attribute, not
  // `:has`, so a hidden Activity segment cannot keep the bar hidden.
  useSokoBotCreatingBody();

  function showPicture() {
    const look = lastLook.current ?? formatAvatarCode(randomAvatarLook());
    lastLook.current = look;
    ownsPictureEntry.current = true;
    // A history entry, so the back gesture returns to the name step.
    void setParams(
      { step: "picture", name: name.trim(), look },
      { history: "push" },
    );
  }

  function showName() {
    // Pop the entry this flow pushed, so Back and Continue do not stack up;
    // after a reload on the picture step there is none to pop.
    if (ownsPictureEntry.current) {
      ownsPictureEntry.current = false;
      window.history.back();
    } else {
      void setParams({ step: null });
    }
  }

  function pickLook(look: string) {
    lastLook.current = look;
    void setParams({ look });
  }

  function handleContinue(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (name.trim()) showPicture();
    else {
      setBlank(true);
      nameInputRef.current?.focus();
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending || !avatarCode || !studioReady) return;
    create(avatarCode);
  }

  /** Create the bot, then give it the look picked; Core draws it a random one meanwhile. */
  function create(code: string) {
    const trimmed = pictureName;
    if (!trimmed) return;
    startTransition(async () => {
      const result = await createSokoBotAction({
        input: {
          name: trimmed,
          // Core keeps this look, or draws a random one if another bot took it meanwhile.
          avatarCode: code,
          // Its stand-up and wraps run on this clock, not Core's Berlin default.
          timezone: getDefaultTimezone(),
        },
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("error"));
        return;
      }
      // Both paths end in the bot's room, so it says hello before either.
      await openNewSokoBotRoom(result.value.id);
      if (onCreated) {
        onCreated();
        return;
      }
      setCreated({
        name: result.value.name ?? trimmed,
        avatarCode: result.value.avatarCode ?? null,
        imageUrl: result.value.avatarImageUrl ?? null,
        orbSeed: botFaceSeed(result.value, result.value.userId),
      });
      // Let the reveal play, then the last step: mail and calendar.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      router.push(setupAssistantConnectPath(SOKO_BOT_ROUTE));
    });
  }

  if (created) {
    return (
      <div className="mx-auto flex w-full max-w-lg flex-col items-center px-4 py-12 md:py-20">
        <div
          className={cn(
            "animate-in zoom-in-50 fade-in fill-mode-both duration-500",
            "ease-[cubic-bezier(0.25,1,0.5,1)]",
          )}
        >
          <BotFace
            imageUrl={created.imageUrl}
            seed={created.orbSeed}
            orbSize={128}
            avatarCode={created.avatarCode}
            avatarSize={128}
            alt={tChat("avatarAlt")}
            className="size-32"
          />
        </div>
        <h1 className="animate-in fade-in slide-in-from-bottom-2 fill-mode-both text-foreground mt-8 text-center text-2xl font-light delay-300 duration-500 md:text-3xl text-balance wrap-anywhere tracking-tight">
          {t("successTitle", { name: created.name })}
        </h1>
        <p className="animate-in fade-in fill-mode-both text-muted-foreground mt-3 text-sm delay-700 duration-500">
          {t("successHint")}
        </p>
      </div>
    );
  }

  return (
    <div className={SOKO_BOT_SETUP_FRAME_CLASS}>
      <SokoBotSetupSteps current={step === "name" ? 1 : 2} />
      {/* noValidate: an empty name gets the same inline error as a blank one, not the browser's bubble. */}
      <form
        hidden={step !== "name"}
        noValidate
        onSubmit={handleContinue}
        className={step === "name" ? "flex flex-col gap-8" : "hidden"}
      >
        <SokoBotSetupHeader title={t("nameTitle")} hint={t("nameHint")} />
        <div className="flex flex-col gap-2">
          <Label htmlFor={nameId}>{t("nameLabel")}</Label>
          <Input
            ref={nameInputRef}
            id={nameId}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setBlank(false);
            }}
            maxLength={NAME_MAX}
            placeholder={t("namePlaceholder")}
            required
            autoComplete="off"
            autoFocus
            aria-invalid={blank || undefined}
            aria-describedby={blank ? `${nameId}-error` : undefined}
          />
          {blank ? (
            <FormErrorText id={`${nameId}-error`} role="alert">
              {t("nameRequired")}
            </FormErrorText>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <Button type="submit" variant="primary" className="w-full">
            {t("continue")}
          </Button>
          {secondaryAction}
        </div>
      </form>
      {/* Mounted from the start, so the studio loads while the name is typed. */}
      <form
        hidden={step !== "picture"}
        onSubmit={handleSubmit}
        className={step === "picture" ? "flex flex-col gap-8" : "hidden"}
      >
        <SokoBotSetupHeader
          faceless
          title={t("pictureTitle", { name: pictureName ?? "" })}
          hint={t(
            paidByOrganization
              ? "pictureSpendNoticeOrganization"
              : "pictureSpendNotice",
            { name: pictureName ?? "" },
          )}
          headingRef={pictureHeadingRef}
        />
        {/* Locked while creating: the bot gets the picture picked on submit.
            The scroll margin keeps a focused picture clear of the pinned buttons. */}
        <fieldset
          disabled={isPending}
          className={cn(HOLDER_CLASS, "min-w-0 [&_button]:scroll-mb-40")}
        >
          <div className={cn(HOLDER_ITEM_CLASS, "p-3")}>
            <AvatarStudio
              compact
              code={avatarCode}
              onChange={pickLook}
              onMoreDetailsChange={setDetailsOpen}
              studioRef={handleStudioRef}
            />
          </div>
        </fieldset>
        {/* Pinned to the foot at every size, so Create stays in reach above the pictures.
            Back sits beside Create in one row: a taller bar hid the pictures it sits over. */}
        <div
          className={cn(
            "bg-background sticky bottom-0 flex gap-2 pt-3",
            CHAT_MOBILE_COMPOSER_SAFE_AREA_PB,
          )}
        >
          {/* Same look as the preview above; decorative, the preview carries the name.
              Flush against Back's icon, so mini and icon take no more room than Back with its label. */}
          {detailsOpen && avatarCode ? (
            <LiveBotAvatarLazy
              code={avatarCode}
              state="idle"
              size={40}
              className="ring-border -me-2 size-10 rounded-full ring-1"
            />
          ) : null}
          {/* While the mini shows, Back keeps only its icon, so Create keeps
              the width it has with More details closed and a long name fits. */}
          <Button
            type="button"
            variant="ghost"
            size={detailsOpen ? "icon" : "default"}
            disabled={isPending}
            onClick={showName}
          >
            <ArrowLeft aria-hidden />
            <span className={cn(detailsOpen && "sr-only")}>{t("back")}</span>
          </Button>
          <Button
            type="submit"
            variant="primary"
            className="min-w-0 flex-1"
            // Locked while it creates or while the preview chunk loads, so a second submit cannot race the first.
            disabled={isPending || !avatarCode || !studioReady}
            loading={isPending}
          >
            {/* Buttons do not wrap: a long name would push the phone page sideways. */}
            <span className="truncate">
              {t("submit", { name: pictureName ?? "" })}
            </span>
          </Button>
        </div>
      </form>
    </div>
  );
}
