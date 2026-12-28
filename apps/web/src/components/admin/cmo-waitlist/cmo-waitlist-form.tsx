"use client";

import {
  type AdminCmoWaitlistEntry,
  AdminCmoWaitlistStatus,
} from "@sokosumi/core-client";
import { Copy, Ticket, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { createAdminCmoWaitlistEntryAction } from "@/lib/actions/admin-cmo-waitlist/action";
import { cn } from "@/lib/utils";

const DEFAULT_PATRICK_NAME = "Patrick Tobler";
const DEFAULT_PATRICK_ROLE = "Co-founder, CMO.XYZ";
const DEFAULT_PATRICK_AVATAR = "/assets/patrick-tobler.webp";

type CreateMode = "waitlist" | "vip_invited";

interface CmoWaitlistFormProps {
  defaultInviterName: string;
}

export function CmoWaitlistForm({ defaultInviterName }: CmoWaitlistFormProps) {
  const t = useTranslations("App.Admin.CmoWaitlist");
  const fieldId = useId();
  const normalizedDefaultInviter = defaultInviterName.trim();
  const isPatrickDefault =
    normalizedDefaultInviter.length === 0 ||
    normalizedDefaultInviter.toLowerCase() ===
      DEFAULT_PATRICK_NAME.toLowerCase();
  const [mode, setMode] = useState<CreateMode>("vip_invited");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [bonusSpots, setBonusSpots] = useState("0");
  const [invitedBy, setInvitedBy] = useState(
    normalizedDefaultInviter || DEFAULT_PATRICK_NAME,
  );
  const [inviterRole, setInviterRole] = useState(
    isPatrickDefault ? DEFAULT_PATRICK_ROLE : "",
  );
  const [inviterAvatar, setInviterAvatar] = useState(
    isPatrickDefault ? DEFAULT_PATRICK_AVATAR : "",
  );
  const [vipNote, setVipNote] = useState("");
  const [createdVip, setCreatedVip] = useState<AdminCmoWaitlistEntry | null>(
    null,
  );
  const [isPending, startTransition] = useTransition();
  const busyRef = useRef(false);

  const isVip = mode === "vip_invited";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || isPending) {
      return;
    }
    busyRef.current = true;
    startTransition(async () => {
      try {
        const parsedBonus = Number.parseInt(bonusSpots || "0", 10);
        const result = await createAdminCmoWaitlistEntryAction({
          input: {
            email: email.trim() || undefined,
            name: name.trim() || undefined,
            website: website.trim() || undefined,
            status: isVip
              ? AdminCmoWaitlistStatus.VIP_INVITED
              : AdminCmoWaitlistStatus.WAITLIST,
            bonusSpots:
              !isVip && Number.isFinite(parsedBonus) && parsedBonus > 0
                ? parsedBonus
                : 0,
            invitedBy: isVip ? invitedBy.trim() || undefined : undefined,
            inviterRole: isVip ? inviterRole.trim() || undefined : undefined,
            inviterAvatar: isVip
              ? inviterAvatar.trim() || undefined
              : undefined,
            vipNote: isVip ? vipNote.trim() || undefined : undefined,
          },
        });

        if (!result.ok) {
          toast.error(t("Toasts.actionFailed"), {
            description: result.error.message,
          });
          return;
        }

        toast.success(isVip ? t("Toasts.vipCreated") : t("Toasts.added"));
        if (isVip && result.value.vipInviteUrl) {
          setCreatedVip(result.value);
        } else {
          setCreatedVip(null);
        }
        setEmail("");
        setName("");
        setWebsite("");
        setBonusSpots("0");
        setVipNote("");
      } catch {
        toast.error(t("Toasts.actionFailed"));
      } finally {
        busyRef.current = false;
      }
    });
  }

  async function handleCopyCreatedLink() {
    if (!createdVip?.vipInviteUrl) return;
    try {
      await navigator.clipboard.writeText(createdVip.vipInviteUrl);
      toast.success(t("Toasts.copied"));
    } catch {
      toast.error(t("Toasts.copyFailed"));
    }
  }

  return (
    <section className={HOLDER_CLASS}>
      <div className={cn(HOLDER_ITEM_CLASS, "space-y-4 p-4")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold">{t("Form.title")}</h2>
            <p className="text-muted-foreground text-sm">
              {t("Form.description")}
            </p>
          </div>
          <ToggleGroup
            type="single"
            value={mode}
            disabled={isPending}
            onValueChange={(next) => {
              if (next === "waitlist" || next === "vip_invited") {
                setMode(next);
              }
            }}
          >
            <ToggleGroupItem value="vip_invited">
              <Ticket className="mr-1.5 size-4" />
              {t("Form.modeVip")}
            </ToggleGroupItem>
            <ToggleGroupItem value="waitlist">
              <UserPlus className="mr-1.5 size-4" />
              {t("Form.modeWaitlist")}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-email`}>{t("Form.email")}</Label>
              <Input
                id={`${fieldId}-email`}
                type="email"
                required={!isVip}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t("Form.emailPlaceholder")}
                disabled={isPending}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-name`}>{t("Form.name")}</Label>
              <Input
                id={`${fieldId}-name`}
                type="text"
                required={isVip}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("Form.namePlaceholder")}
                disabled={isPending}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-website`}>{t("Form.website")}</Label>
              <Input
                id={`${fieldId}-website`}
                type="text"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder={t("Form.websitePlaceholder")}
                disabled={isPending}
              />
            </div>
          </div>

          {isVip ? (
            <div className="grid gap-3 md:grid-cols-4">
              <div className="space-y-1.5">
                <Label htmlFor={`${fieldId}-invitedBy`}>
                  {t("Form.invitedBy")}
                </Label>
                <Input
                  id={`${fieldId}-invitedBy`}
                  type="text"
                  value={invitedBy}
                  onChange={(e) => setInvitedBy(e.target.value)}
                  placeholder={t("Form.invitedByPlaceholder")}
                  disabled={isPending}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${fieldId}-inviterRole`}>
                  {t("Form.inviterRole")}
                </Label>
                <Input
                  id={`${fieldId}-inviterRole`}
                  type="text"
                  value={inviterRole}
                  onChange={(e) => setInviterRole(e.target.value)}
                  placeholder={t("Form.inviterRolePlaceholder")}
                  disabled={isPending}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${fieldId}-inviterAvatar`}>
                  {t("Form.inviterAvatar")}
                </Label>
                <Input
                  id={`${fieldId}-inviterAvatar`}
                  type="text"
                  value={inviterAvatar}
                  onChange={(e) => setInviterAvatar(e.target.value)}
                  placeholder={t("Form.inviterAvatarPlaceholder")}
                  disabled={isPending}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${fieldId}-vipNote`}>
                  {t("Form.vipNote")}
                </Label>
                <Input
                  id={`${fieldId}-vipNote`}
                  type="text"
                  value={vipNote}
                  onChange={(e) => setVipNote(e.target.value)}
                  placeholder={t("Form.vipNotePlaceholder")}
                  disabled={isPending}
                />
              </div>
            </div>
          ) : (
            <div className="max-w-xs space-y-1.5">
              <Label htmlFor={`${fieldId}-bonus`}>{t("Form.bonusSpots")}</Label>
              <Input
                id={`${fieldId}-bonus`}
                type="number"
                min={0}
                max={10000}
                value={bonusSpots}
                onChange={(e) => setBonusSpots(e.target.value)}
                disabled={isPending}
              />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={isPending}>
              {isVip ? t("Form.submitVip") : t("Form.submitWaitlist")}
            </Button>
          </div>
        </form>

        {createdVip?.vipInviteUrl ? (
          <div className="bg-muted flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-medium">
                {t("Form.createdVipBanner")}
              </p>
              <code className="block truncate text-xs">
                {createdVip.vipInviteUrl}
              </code>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleCopyCreatedLink}
            >
              <Copy className="mr-1.5 size-4" />
              {t("Form.copyVipLink")}
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
