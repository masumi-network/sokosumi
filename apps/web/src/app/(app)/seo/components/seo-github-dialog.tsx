"use client";

import type { SeoGithubChange } from "@sokosumi/core-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { seoGithubAction } from "@/lib/actions/seo-connections/action";
import { useSession } from "@/lib/auth/auth.client";

export function SeoGithubDialog({
  auditId,
  onClose,
  restoreFocus,
}: {
  auditId: string;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const t = useTranslations("App.Seo.github");
  const integrations = useTranslations("App.SokoBot.Integrations");
  const { data: session } = useSession();
  const viewerId = session?.user.id;
  const organizationId = session?.session.activeOrganizationId ?? null;
  const queryKey = ["seo-github", organizationId, viewerId, auditId];
  const cache = useQueryClient();
  async function request(change?: SeoGithubChange) {
    const result = await seoGithubAction({
      viewerId,
      organizationId,
      auditId,
      change,
    });
    if (!result.ok)
      throw new Error(result.error.status === 422 ? "repository" : "access");
    return result.value;
  }
  const settings = useQuery({
    queryKey,
    queryFn: () => request(),
    enabled: !!viewerId,
    retry: false,
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: (change: SeoGithubChange) => request(change),
    onSuccess: (data) => cache.setQueryData(queryKey, data),
  });
  const { accounts = [], grant } = settings.data ?? {};
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto overscroll-contain"
        showCloseButton={false}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("manage")}</DialogTitle>
          <DialogDescription>{t("scope")}</DialogDescription>
        </DialogHeader>
        {settings.isPending && <p role="status">{t("loading")}</p>}
        {settings.isError && <p role="alert">{t("loadError")}</p>}
        {grant && (
          <div className="space-y-2 text-sm">
            <p className="break-all font-medium">
              {grant.repository ?? t("grantedByMember")}
            </p>
            {grant.repository && (
              <p>{grant.available ? t("enabled") : t("unavailable")}</p>
            )}
            {grant.canRevoke && (
              <Button
                type="button"
                variant="outline"
                disabled={save.isPending}
                onClick={() => save.mutate({ revoke: grant.id })}
              >
                {t("revoke")}
              </Button>
            )}
          </div>
        )}
        {!grant &&
          settings.isSuccess &&
          (accounts.length ? (
            <form
              id="seo-github-grant"
              className="space-y-4"
              key={viewerId}
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                save.mutate({
                  integrationId: String(form.get("integrationId")),
                  repository: String(form.get("repository")).trim(),
                });
              }}
            >
              <fieldset className="space-y-2 text-sm" disabled={save.isPending}>
                <legend className="font-medium">{t("account")}</legend>
                {accounts.map((account) => (
                  <label key={account.id} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="integrationId"
                      required
                      value={account.id}
                      defaultChecked={accounts.length === 1}
                    />
                    {account.personal
                      ? t("personal")
                      : t("organization", {
                          name: account.botName ?? t("shared"),
                        })}
                  </label>
                ))}
              </fieldset>
              <label className="block space-y-2 text-sm font-medium">
                {t("repository")}
                <Input
                  name="repository"
                  required
                  maxLength={140}
                  autoComplete="off"
                  placeholder="owner/repository"
                  disabled={save.isPending}
                />
              </label>
            </form>
          ) : (
            <p className="text-sm">
              {settings.data.githubAppConfigured
                ? t("missing")
                : integrations("githubUnavailable")}
            </p>
          ))}
        {save.isError && (
          <p role="alert" className="text-sm text-destructive">
            {save.error.message === "repository"
              ? t("repoError")
              : t("saveError")}
          </p>
        )}
        <Link
          href="/connections?provider=github"
          prefetch={false}
          className="text-sm underline underline-offset-4"
        >
          {t("manageAccounts")}
        </Link>
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            {t("close")}
          </Button>
          {!grant && accounts.length > 0 && (
            <Button
              type="submit"
              form="seo-github-grant"
              loading={save.isPending}
            >
              {t("allow")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
