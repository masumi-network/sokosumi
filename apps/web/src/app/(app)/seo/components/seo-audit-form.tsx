"use client";

import { ArrowUpRight, Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SEO_AUDIT_NAME_MAX } from "./seo-audit-name";
import { SeoField, seoFieldHelpId } from "./seo-form-fields";
import type { useCreateSeoAudit } from "./use-create-seo-audit";

export function SeoAuditForm({
  form,
  showCancel = false,
}: {
  form: ReturnType<typeof useCreateSeoAudit>;
  showCancel?: boolean;
}) {
  const t = useTranslations("App.Seo");
  return (
    <form
      aria-label={t("audits.create")}
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit(new FormData(event.currentTarget));
      }}
    >
      <SeoField id="seo-audit-url" label={t("audits.firstPage")}>
        <Input
          id="seo-audit-url"
          name="url"
          // Not type="url": it refuses "example.com", which submit completes to https://.
          inputMode="url"
          autoComplete="url"
          placeholder={t("audits.urlPlaceholder")}
          maxLength={4096}
          required
          // Read-only keeps keyboard focus in the field; disabled drops it.
          readOnly={form.pending}
        />
      </SeoField>
      <SeoField
        id="seo-audit-name"
        label={t("audits.name")}
        help={t("audits.nameHelp")}
      >
        <Input
          id="seo-audit-name"
          name="name"
          aria-describedby={seoFieldHelpId("seo-audit-name")}
          maxLength={SEO_AUDIT_NAME_MAX}
          readOnly={form.pending}
        />
      </SeoField>
      {form.error ? (
        <p role="alert" className="text-destructive text-sm">
          {form.error}
        </p>
      ) : null}
      {/* A site behind bot protection refuses the audit's read; the crawler page says how to let it in. A new tab keeps the typed URL. */}
      <p className="text-muted-foreground text-sm">
        {t.rich("audits.crawler", {
          link: (chunks) => (
            <Link
              href="/bots/seo-bot"
              target="_blank"
              rel="noopener"
              className="text-foreground underline underline-offset-4"
            >
              {chunks}
              {/* Seen as the arrow, heard as the words. */}
              <ArrowUpRight
                aria-hidden
                className="ms-0.5 inline size-3.5 align-text-bottom"
              />
              <span className="sr-only">{t("audits.opensInNewTab")}</span>
            </Link>
          ),
        })}
      </p>
      {/* The one line of cost and consent, right above the button that creates the audit. */}
      <p className="text-muted-foreground text-sm">{t("audits.disclosure")}</p>
      {/* Outside a dialog the button sits on the edge the fields start on. */}
      <DialogFooter className={showCancel ? undefined : "sm:justify-start"}>
        {showCancel ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => form.setOpen(false)}
            disabled={form.pending}
          >
            {t("cancel")}
          </Button>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          loading={form.pending}
          disabled={form.pending}
        >
          {/* Plus reads as add: the dialog adds an audit, onboarding moves on. */}
          {showCancel ? <Plus /> : null}
          {t("audits.create")}
        </Button>
      </DialogFooter>
    </form>
  );
}
