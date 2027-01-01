"use client";

import type { SeoGithubChange } from "@sokosumi/core-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { GithubRepositorySetup } from "@/components/github-repository-setup";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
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
  const repositoryId = useId();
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

  const accountName = (account: (typeof accounts)[number]) =>
    account.personal
      ? t("personal")
      : t("organization", { name: account.botName ?? t("shared") });
  // The footer holds the one action the dialog is open for. With a grant or
  // an account to choose from, connecting is the side path and sits inline.
  const connectButton = canConnect && (
    <Button
      type="button"
      variant={empty || grant ? "default" : "outline"}
      className={empty ? undefined : "w-full sm:w-auto"}
      disabled={busy}
      loading={connect.isPending}
      onClick={() => connect.mutate()}
    >
      {t("connect")}
    </Button>
  );
  const assistantButton = needsAssistant && (
    <Button
      asChild
      variant={empty || grant ? "default" : "outline"}
      className={empty ? undefined : "w-full sm:w-auto"}
    >
      <Link href={SOKO_BOT_ROUTE}>{t("setupAssistant")}</Link>
    </Button>
  );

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
        <DialogHeader className="text-left">
          <DialogTitle>{t("manage")}</DialogTitle>
          <DialogDescription>{description()}</DialogDescription>
        </DialogHeader>
        {settings.isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("loading")}
          </p>
        )}
        {settings.isError && (
          <p role="alert" className="text-sm text-destructive">
            {t("loadError")}
          </p>
        )}
        {grant && (
          <div className="space-y-3 text-sm">
            <div className="space-y-1">
              <p className="break-all font-medium">
                {grant.repository ?? t("grantedByMember")}
              </p>
              {grant.shared && grant.repository && (
                <p className="text-muted-foreground">{t("grantedByMember")}</p>
              )}
            </div>
            {grant.repository &&
              (grant.available ? (
                <p className="flex items-start gap-2">
                  <CircleCheck
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0"
                  />
                  {t("enabled")}
                </p>
              ) : (
                <Alert variant="destructive" role="status">
                  <TriangleAlert aria-hidden="true" />
                  <AlertDescription>
                    {grant.shared ? t("sharedUnavailable") : t("unavailable")}
                  </AlertDescription>
                </Alert>
              ))}
            {grant.canRevoke && (
              <Button
                type="button"
                variant="outline"
                className="w-full sm:w-auto"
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
            {accounts.length === 1 ? (
              // One connection is a fact, not a choice.
              accounts.map((account) => (
                <div key={account.id} className="space-y-1 text-sm">
                  <p className="font-medium">{t("account")}</p>
                  <p className="text-muted-foreground">
                    {accountName(account)}
                  </p>
                  <input
                    type="hidden"
                    name="integrationId"
                    value={account.id}
                  />
                </div>
              ))
            ) : (
              <fieldset className="text-sm" disabled={busy}>
                <legend className="mb-1 font-medium">{t("account")}</legend>
                {accounts.map((account) => (
                  <label
                    key={account.id}
                    className="flex min-h-11 cursor-pointer items-center gap-3"
                  >
                    <input
                      type="radio"
                      name="integrationId"
                      required
                      value={account.id}
                      className="size-4 shrink-0 accent-foreground"
                    />
                    {accountName(account)}
                  </label>
                ))}
              </fieldset>
            )}
            <div className="space-y-2">
              <Label htmlFor={repositoryId}>{t("repository")}</Label>
              <Input
                id={repositoryId}
                name="repository"
                required
                maxLength={140}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="owner/repository"
                disabled={busy}
              />
            </div>
          </form>
        )}
        {save.isError && (
          <p role="alert" className="text-sm text-destructive">
            {save.error.message === "repository"
              ? t("repoError")
              : t("saveError")}
          </p>
        )}
        {!empty && settings.isSuccess && <Separator />}
        {canConnect && (
          <div className="space-y-3">
            {!empty && (
              <p className="text-sm text-muted-foreground">{t("separate")}</p>
            )}
            <GithubRepositorySetup
              apps={installUrl ? [{ access: "read_only", installUrl }] : []}
              managed={managed}
              access={access}
              onChange={(choice) =>
                setUseManaged(choice === "managed_read_only")
              }
              busy={busy}
            />
            {!empty && connectButton}
          </div>
        )}
        {!empty && needsAssistant && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {t("needsAssistant")}
            </p>
            {assistantButton}
          </div>
        )}
        {connect.isError && (
          <p role="alert" className="text-sm text-destructive">
            {t("connectError")}
          </p>
        )}
        {accounts.some((account) => account.personal) && (
          <Link
            href="/connections?provider=github"
            prefetch={false}
            className="inline-flex min-h-6 items-center text-sm text-muted-foreground underline underline-offset-4"
          >
            {t("manageAccounts")}
          </Link>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t("close")}
          </Button>
          {empty && assistantButton}
          {empty && connectButton}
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
