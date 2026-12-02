"use client";

import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  removeNewsletterSendingDomain,
  saveNewsletterSendingDomain,
} from "@/lib/actions/newsletter/sending-domain";

export function FallbackNote({
  fallbackAvailable,
}: {
  fallbackAvailable: boolean;
}) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  return (
    <p className="text-muted-foreground text-sm text-pretty">
      {fallbackAvailable ? t("fallback") : t("noFallback")}
    </p>
  );
}

export function AddDomainForm({
  fallbackAvailable,
  projectId,
}: {
  fallbackAvailable: boolean;
  projectId: string;
}) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  const [fromAddress, setFromAddress] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const result = await saveNewsletterSendingDomain({
        projectId,
        fromAddress,
      });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      toast.success(t("added"));
    } catch {
      setError(t("errors.generic"));
    } finally {
      setPending(false);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="min-w-0 space-y-3">
      <div className="space-y-2">
        <Label htmlFor="newsletter-from-address">{t("fromAddress")}</Label>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Input
            id="newsletter-from-address"
            name="fromAddress"
            type="email"
            autoComplete="off"
            inputMode="email"
            placeholder={t("fromAddressPlaceholder")}
            value={fromAddress}
            onChange={(event) => setFromAddress(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={
              error
                ? "newsletter-from-address-error"
                : "newsletter-from-address-hint"
            }
            className="min-w-0 flex-1 basis-56"
          />
          <Button type="submit" variant="primary" loading={pending}>
            {t("add")}
          </Button>
        </div>
        {error ? (
          <p
            id="newsletter-from-address-error"
            role="alert"
            className="text-semantic-destructive text-sm"
          >
            {error}
          </p>
        ) : (
          <p
            id="newsletter-from-address-hint"
            className="text-muted-foreground text-sm text-pretty"
          >
            {t("fromAddressHint")}
          </p>
        )}
      </div>
      <FallbackNote fallbackAvailable={fallbackAvailable} />
    </form>
  );
}

export function RemoveDomainButton({
  domain,
  projectId,
}: {
  domain: string;
  projectId: string;
}) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function handleRemove() {
    setPending(true);
    setError("");
    try {
      const result = await removeNewsletterSendingDomain({ projectId });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setOpen(false);
      toast.success(t("remove.success"));
    } catch {
      setError(t("errors.generic"));
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(value) => {
        if (!pending) {
          setOpen(value);
          setError("");
        }
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" className="text-muted-foreground">
          {t("remove.action")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("remove.title")}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            {t("remove.description", { domain })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p role="alert" className="text-semantic-destructive text-sm">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>
            {t("remove.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            loading={pending}
            className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
            onClick={(event) => {
              event.preventDefault();
              void handleRemove();
            }}
          >
            {t("remove.action")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
