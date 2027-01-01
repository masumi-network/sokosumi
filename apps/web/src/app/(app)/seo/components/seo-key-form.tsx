"use client";

import { useTranslations } from "next-intl";
import { type FormEvent, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import {
  SEO_CONNECTION_NAMES,
  type SeoKeyProvider,
} from "@/lib/seo/connection-provider";
import { SeoField, seoFieldHelpId } from "./seo-form-fields";
import type { SeoConnection } from "./use-seo-connection";

/** The key of one source. A key that fails stays in its field, so the reader can correct it. */
export function SeoKeyForm({
  provider,
  model,
  onClose,
}: {
  provider: SeoKeyProvider;
  model: SeoConnection;
  /** The source is connected, or the reader cancelled. */
  onClose: () => void;
}) {
  const t = useTranslations("App.Seo");
  const id = useId();
  const keyId = `${id}-key`;
  const addressId = `${id}-address`;
  const errorId = `${id}-error`;
  const first = useRef<HTMLInputElement>(null);
  const withAddress = provider === "umami";
  const saving = model.busy === "save";
  useFocusWhen(first, true);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const saved = await model.saveKey({
      key: String(form.get("key")),
      ...(withAddress && { address: String(form.get("address")) }),
    });
    if (saved) onClose();
    else first.current?.focus();
  }

  const described = [
    seoFieldHelpId(keyId),
    ...(model.error ? [errorId] : []),
  ].join(" ");
  return (
    <form
      aria-label={t("webAnalytics.form.label", {
        provider: SEO_CONNECTION_NAMES[provider],
      })}
      className="space-y-3"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {withAddress ? (
        <SeoField
          id={addressId}
          label={t("webAnalytics.form.address")}
          help={t("webAnalytics.form.addressHelp")}
        >
          {/* Text, not "url": people paste the address without https. */}
          <Input
            ref={first}
            id={addressId}
            name="address"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            maxLength={2048}
            readOnly={saving}
            aria-describedby={seoFieldHelpId(addressId)}
          />
        </SeoField>
      ) : null}
      <SeoField
        id={keyId}
        label={t("webAnalytics.form.key")}
        help={t(`webAnalytics.key.${provider}`)}
      >
        <Input
          ref={withAddress ? undefined : first}
          id={keyId}
          name="key"
          type="password"
          // "off" is ignored for passwords: this keeps the saved Sokosumi password out of the field.
          autoComplete="new-password"
          spellCheck={false}
          required
          maxLength={4096}
          readOnly={saving}
          aria-describedby={described}
        />
      </SeoField>
      {model.error ? (
        <p id={errorId} role="alert" className="text-destructive text-sm">
          {model.error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={saving}>
          {t("webAnalytics.form.save")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={onClose}
        >
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
