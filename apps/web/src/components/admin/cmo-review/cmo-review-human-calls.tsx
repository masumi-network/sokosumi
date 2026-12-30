"use client";

import type {
  AdminCmoReviewHumanReview,
  AdminCmoReviewQueueItem,
} from "@sokosumi/core-client";
import { Ban, Check, HelpCircle, RotateCcw } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import {
  approveAdminCmoReviewPostAction,
  cancelAdminCmoReviewPostAction,
  regenerateAdminCmoReviewPostAction,
} from "@/lib/actions/admin-cmo-review/action";
import { cn } from "@/lib/utils";

import { CmoReviewVideoFrames } from "./cmo-review-video-frames";

type CallAction = "approve" | "cancel" | "remake";

/** What a Remake from a human call started, so the page lists it at once. */
export interface HumanCallRemake {
  humanReview: AdminCmoReviewHumanReview;
  note: string | null;
}

function HumanCallRow({
  post,
  onDone,
}: {
  post: AdminCmoReviewQueueItem;
  onDone: (postId: string, remade?: HumanCallRemake) => void;
}) {
  const t = useTranslations("App.Admin.CmoReview.humanCalls");
  const formatter = useFormatter();
  const [busy, setBusy] = useState<CallAction | null>(null);
  const [remaking, setRemaking] = useState(false);
  const [note, setNote] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);

  async function run(action: CallAction) {
    if (busy) return;
    setBusy(action);
    try {
      const result =
        action === "approve"
          ? await approveAdminCmoReviewPostAction({
              input: { postId: post.id },
            })
          : action === "cancel"
            ? await cancelAdminCmoReviewPostAction({
                input: { postId: post.id },
              })
            : await regenerateAdminCmoReviewPostAction({
                input: {
                  postId: post.id,
                  target: "both",
                  ...(note.trim() ? { note: note.trim() } : {}),
                },
              });
      if (!result.ok) {
        toast.error(result.error.message || t("failed"));
        return;
      }
      toast.success(t(`done.${action}`));
      setConfirmCancel(false);
      onDone(
        post.id,
        action === "remake" && "humanReview" in result.value
          ? { humanReview: result.value.humanReview, note: note.trim() || null }
          : undefined,
      );
    } catch {
      toast.error(t("failed"));
    } finally {
      setBusy(null);
    }
  }

  const call = post.humanCall;
  const video = post.media.find((item) => item.kind === "video");
  const image = post.media.find((item) => item.kind !== "video");

  return (
    <li className={cn(HOLDER_ITEM_CLASS, "space-y-3 rounded-lg p-4")}>
      {call && (
        <div className="space-y-1">
          <p className="text-sm font-medium">{call.note}</p>
          <p className="text-muted-foreground text-xs">
            {t("flaggedBy", {
              name: call.by.name,
              time: formatter.dateTime(new Date(call.flaggedAt), "dateTime"),
            })}
          </p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium">{post.businessName}</span>
        <Badge variant="secondary" className="text-2xs">
          {post.provider}
        </Badge>
        <Badge variant="outline" className="text-2xs">
          {post.format}
        </Badge>
        <span className="text-muted-foreground">
          {post.scheduledAt
            ? formatter.dateTime(new Date(post.scheduledAt), "dateTime")
            : post.status}
        </span>
      </div>
      <div
        className={cn(
          "grid gap-3",
          !video && "sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]",
        )}
      >
        <p className="bg-muted line-clamp-6 rounded-lg p-3 text-sm whitespace-pre-wrap">
          {post.text}
        </p>
        {video ? (
          <CmoReviewVideoFrames url={video.url} />
        ) : image ? (
          <img
            src={image.url}
            alt=""
            className="border-border bg-muted max-h-48 w-full rounded-lg border object-contain"
          />
        ) : null}
      </div>
      {remaking && (
        <Input
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t("remakeNotePlaceholder")}
          aria-label={t("remakeNotePlaceholder")}
          maxLength={400}
          autoFocus
        />
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy !== null}
          onClick={() => setConfirmCancel(true)}
        >
          <Ban className="size-4" aria-hidden />
          {t("cancelPost")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={busy === "remake"}
          disabled={busy !== null && busy !== "remake"}
          onClick={() => (remaking ? void run("remake") : setRemaking(true))}
        >
          <RotateCcw className="size-4" aria-hidden />
          {remaking ? t("confirmRemake") : t("remake")}
        </Button>
        <Button
          type="button"
          size="sm"
          loading={busy === "approve"}
          disabled={busy !== null && busy !== "approve"}
          onClick={() => void run("approve")}
        >
          <Check className="size-4" aria-hidden />
          {t("approve")}
        </Button>
      </div>

      <AlertDialog
        open={confirmCancel}
        onOpenChange={(open) => {
          if (!busy) setConfirmCancel(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("cancelTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("cancelDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>
              {t("keep")}
            </AlertDialogCancel>
            <AlertDialogAction
              loading={busy === "cancel"}
              onClick={(event) => {
                event.preventDefault();
                void run("cancel");
              }}
            >
              {t("cancelPost")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/** Posts the review agent left for a person, with the question it asked. */
export function CmoReviewHumanCalls({
  posts,
  onDone,
}: {
  posts: AdminCmoReviewQueueItem[];
  onDone: (postId: string, remade?: HumanCallRemake) => void;
}) {
  const t = useTranslations("App.Admin.CmoReview.humanCalls");
  const formatter = useFormatter();
  if (posts.length === 0) return null;

  return (
    <section
      aria-labelledby="cmo-review-human-calls-title"
      data-testid="cmo-review-human-calls"
      className={HOLDER_CLASS}
    >
      <div className="mb-3 space-y-0.5">
        <h2
          id="cmo-review-human-calls-title"
          className="flex items-center gap-2 text-base font-semibold"
        >
          <HelpCircle className="size-4" aria-hidden />
          {t("title")}
          <Badge>{formatter.number(posts.length)}</Badge>
        </h2>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </div>
      <ul className="space-y-3">
        {posts.map((post) => (
          <HumanCallRow key={post.id} post={post} onDone={onDone} />
        ))}
      </ul>
    </section>
  );
}
