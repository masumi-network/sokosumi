"use client";

import type { SeoGithubChange } from "@sokosumi/core-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { GithubRepositorySetup } from "@/components/github-repository-setup";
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
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { startSokoBotConnect } from "@/lib/soko-bot/start-integration-connect";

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
    onSuccess: (data) => {
      cache.setQueryData(queryKey, data);
      if (!data.accounts.some((account) => account.personal)) {
        void settings.refetch();
      }
    },
  });
  const [useManaged, setUseManaged] = useState(false);
  const connect = useMutation({
    mutationFn: async () => {
      const error = await startSokoBotConnect("github", {
        githubAccess: access,
        returnTo: `/seo?auditId=${encodeURIComponent(auditId)}&connected=github`,
      });
      if (error) throw new Error("connect");
    },
  });
  const {
    accounts = [],
    grant,
    installUrl,
    managed,
    needsAssistant,
  } = settings.data ?? {};
  const empty = settings.isSuccess && !grant && !accounts.length;
  const busy = save.isPending || connect.isPending;
  const canConnect = settings.isSuccess && !!(installUrl || managed);
  const access =
    managed && (useManaged || !installUrl) ? "managed_read_only" : "read_only";

  function description() {
    if (!empty) return t("scope");
    if (needsAssistant) return t("needsAssistant");
    if (canConnect) return t("missing");
    if (settings.isFetching) return t("loading");
    return integrations("githubUnavailable");
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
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
          <DialogDescription>{description()}</DialogDescription>
        </DialogHeader>
        {settings.isPending && <p role="status">{t("loading")}</p>}
        {settings.isError && <p role="alert">{t("loadError")}</p>}
        {grant && (
          <div className="space-y-2 text-sm">
            <p className="break-all font-medium">
              {grant.repository ?? t("grantedByMember")}
            </p>
            {grant.shared && <p>{t("grantedByMember")}</p>}
            {grant.repository && (
              <p>
                {grant.available
                  ? t("enabled")
                  : grant.shared
                    ? t("sharedUnavailable")
                    : t("unavailable")}
              </p>
            )}
            {grant.canRevoke && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => save.mutate({ revoke: grant.id })}
              >
                {t("revoke")}
              </Button>
            )}
          </div>
        )}
        {!grant && settings.isSuccess && accounts.length > 0 && (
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
            <fieldset className="space-y-2 text-sm" disabled={busy}>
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
                disabled={busy}
              />
            </label>
          </form>
        )}
        {canConnect && (
          <>
            {!empty && <p className="text-sm">{t("separate")}</p>}
            <GithubRepositorySetup
              apps={installUrl ? [{ access: "read_only", installUrl }] : []}
              managed={managed}
              access={access}
              onChange={(choice) =>
                setUseManaged(choice === "managed_read_only")
              }
              busy={busy}
            />
          </>
        )}
        {!empty && needsAssistant && (
          <p className="text-sm">{t("needsAssistant")}</p>
        )}
        {connect.isError && (
          <p role="alert" className="text-sm text-destructive">
            {t("connectError")}
          </p>
        )}
        {save.isError && (
          <p role="alert" className="text-sm text-destructive">
            {save.error.message === "repository"
              ? t("repoError")
              : t("saveError")}
          </p>
        )}
        {(grant || accounts.length > 0) && (
          <Link
            href="/connections?provider=github"
            prefetch={false}
            className="text-sm underline underline-offset-4"
          >
            {t("manageAccounts")}
          </Link>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t("close")}
          </Button>
          {needsAssistant && (
            <Button asChild>
              <Link href={SOKO_BOT_ROUTE}>{t("setupAssistant")}</Link>
            </Button>
          )}
          {canConnect && (
            <Button
              type="button"
              disabled={busy}
              loading={connect.isPending}
              onClick={() => connect.mutate()}
            >
              {t("connect")}
            </Button>
          )}
          {!grant && accounts.length > 0 && (
            <Button
              type="submit"
              form="seo-github-grant"
              disabled={busy}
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
