"use client";

import { ArrowLeftRight, Check, ChevronDown, Unplug } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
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
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SeoGoogleAvatar } from "./seo-google-avatar";
import { SEO_WRAP_CLASS } from "./seo-shared";
import { type SeoConnection, seoConnectionAccount } from "./use-seo-connection";

/**
 * A connected account: one chip with a check that says so. A press opens its
 * menu, which names the Google account and holds the two rare account
 * actions, so they do not sit beside the step's own action.
 */
export function SeoConnectedAccount({
  name,
  model,
}: {
  /** The source's display name, for example "Search Console". */
  name: string;
  model: SeoConnection;
}) {
  const t = useTranslations("App.Seo");
  const [menu, setMenu] = useState(false);
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const busy = model.busy !== null;
  const account = seoConnectionAccount(model.status.data);
  return (
    <>
      <DropdownMenu
        open={menu && !busy}
        // A press during a change must not open the menu when the change ends.
        onOpenChange={(open) => setMenu(open && !busy)}
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant="default"
            size="sm"
            className={SEO_WRAP_CLASS}
            loading={busy}
          >
            {/* The text says the state too: the colour is never the only sign. */}
            <span
              aria-hidden
              className="bg-semantic-success text-semantic-success-foreground flex size-4 shrink-0 items-center justify-center rounded-full"
            >
              <Check className="size-2.5" strokeWidth={3} />
            </span>
            {t("connections.connected", { provider: name })}
            <ChevronDown className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-w-80">
          <DropdownMenuLabel className="flex items-center gap-3 font-normal">
            <SeoGoogleAvatar account={account} />
            <span className="min-w-0">
              <span className="block truncate font-medium">
                {account?.name ?? account?.email ?? name}
              </span>
              <span className="text-muted-foreground block truncate">
                {account?.name ? account.email : t("connections.googleAccount")}
              </span>
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              // The menu closes now: it must not open again when the switch ends.
              setMenu(false);
              void model.connect();
            }}
          >
            <ArrowLeftRight />
            {t("connections.changeAccount")}
          </DropdownMenuItem>
          {/* One press must not remove the account: the reader confirms first. */}
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => setAsking(true)}
          >
            <Unplug />
            {t("connections.disconnectAccount")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          // The menu item that opened the question is gone: focus returns to the line.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <AlertDialogHeader className="text-start">
            <AlertDialogTitle>
              {t("connections.disconnectTitle", { provider: name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("connections.disconnectBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                void model.disconnect();
              }}
            >
              {t("connections.disconnect", { provider: name })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
