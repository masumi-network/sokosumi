"use client";

import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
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
  const [edited, setEdited] = useState<string>();
  const prefilled = edited === undefined && Boolean(form.website);
  const urlInput = useRef<HTMLInputElement>(null);
  const errorId = useId();
  useFocusWhen(urlInput, Boolean(form.error), { resetKey: form.error });
  return (
    <form
      aria-label={t("audits.create")}
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit(new FormData(event.currentTarget));
      }}
    >
      <SeoField
        id="seo-audit-url"
        label={t("audits.firstPage")}
        help={prefilled ? t("audits.websiteSource") : undefined}
      >
        <Input
          ref={urlInput}
          id="seo-audit-url"
          name="url"
          value={edited ?? form.website ?? ""}
          onFocus={(event) => {
            if (edited === undefined && form.website)
              event.currentTarget.select();
          }}
          onChange={(event) => setEdited(event.target.value)}
          // Not type="url": it refuses "example.com", which submit completes to https://.
          inputMode="url"
          autoComplete="url"
          placeholder={t("audits.urlPlaceholder")}
          maxLength={4096}
          required
          aria-invalid={Boolean(form.error) || undefined}
          aria-describedby={
            [
              prefilled && seoFieldHelpId("seo-audit-url"),
              form.error && errorId,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          // Read-only keeps keyboard focus in the field; disabled drops it.
          readOnly={form.pending}
        />
        {form.error ? (
          <p id={errorId} role="alert" className="text-destructive text-sm">
            {form.error}
          </p>
        ) : null}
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
      <Label className="flex items-center gap-2">
        <Checkbox name="includePageCheck" disabled={form.pending} />
        {t("audits.optionalCheck")}
      </Label>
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
