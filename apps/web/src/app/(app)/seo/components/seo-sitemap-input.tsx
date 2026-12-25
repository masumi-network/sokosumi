"use client";

import { Network } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { SeoField, seoFieldHelpId } from "./seo-form-fields";
import { SEO_MAX_PAGES } from "./seo-form-model";
import { SeoSetupStatus } from "./seo-setup-review";
import {
  importedSitemapHints,
  MAX_SITEMAP_IMPORT_BYTES,
} from "./seo-sitemap-model";

export function SeoSitemapInput({
  seed,
  detected,
  searching,
  checked,
}: {
  seed: string;
  detected?: string;
  searching?: boolean;
  checked?: boolean;
}) {
  const [manual, setManual] = useState<string>();
  const [hasFile, setHasFile] = useState(false);
  const [hints, setHints] = useState<string[]>([]);
  const [invalid, setInvalid] = useState(false);
  const [editing, setEditing] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const fieldsId = useId();
  const value = manual ?? (hasFile ? "" : (detected ?? ""));
  const found = hasFile
    ? hints.length > 0
    : manual === undefined && Boolean(detected);
  const t = useTranslations("App.Seo.analysis");
  async function read(input: HTMLInputElement) {
    const file = input.files?.[0];
    setHasFile(Boolean(file));
    setHints([]);
    setInvalid(false);
    input.setCustomValidity("");
    if (!file) return;
    // One source at a time: the file replaces a typed link.
    setManual(undefined);
    input.setCustomValidity(t("sitemapReading"));
    try {
      if (file.size > MAX_SITEMAP_IMPORT_BYTES) throw new Error("Size limit");
      const urls = importedSitemapHints(await file.text(), seed);
      if (file !== input.files?.[0]) return;
      setHints(urls);
      input.setCustomValidity("");
    } catch {
      if (file !== input.files?.[0]) return;
      setInvalid(true);
      input.setCustomValidity(t("sitemapInvalid"));
    }
  }
  /** One source at a time: a typed link replaces the file, also one still being read. */
  function typeLink(link: string) {
    setManual(link);
    const input = fileInput.current;
    if (!input) return;
    input.value = "";
    void read(input);
  }
  return (
    <div
      className="space-y-3"
      // The browser cannot show its message on a closed field.
      onInvalidCapture={() => setEditing(true)}
    >
      <div className="text-muted-foreground flex flex-wrap items-start justify-between gap-x-3 gap-y-1 text-sm">
        <div className="flex min-w-0 flex-1 basis-44 items-start gap-2">
          {!found && <Network aria-hidden className="mt-0.5 size-4 shrink-0" />}
          <SeoSetupStatus found={found}>
            {hasFile ? (
              t("mapFile")
            ) : manual !== undefined ? (
              manual ? (
                <>
                  {t("mapCustom")}{" "}
                  <bdi className="block wrap-anywhere text-xs">{manual}</bdi>
                </>
              ) : (
                t("mapAuto")
              )
            ) : detected ? (
              <>
                <span className="text-foreground font-medium">
                  {t("mapDetected")}
                </span>{" "}
                <bdi className="block wrap-anywhere text-xs">{detected}</bdi>
              </>
            ) : searching ? (
              t("mapSearching")
            ) : checked ? (
              t("mapMissing")
            ) : (
              t("mapAuto")
            )}
          </SeoSetupStatus>
        </div>
        <button
          className="text-foreground min-h-8 rounded-md border border-control-border px-2.5 text-sm font-medium hover:bg-accent"
          type="button"
          aria-expanded={editing}
          aria-controls={fieldsId}
          onClick={() => setEditing((open) => !open)}
        >
          {t("mapOverride")}
        </button>
      </div>
      <div id={fieldsId} hidden={!editing} className="space-y-3">
        <SeoField
          id="seo-custom-sitemap"
          label={t("customSitemap")}
          help={t("customSitemapHelp")}
        >
          <Input
            id="seo-custom-sitemap"
            name="publicSitemapUrl"
            value={value}
            onChange={(event) => typeLink(event.target.value)}
            type="url"
            autoCorrect="off"
            aria-describedby={seoFieldHelpId("seo-custom-sitemap")}
          />
        </SeoField>
        <SeoField
          id="seo-import-sitemap"
          label={t("importSitemap")}
          help={t("importSitemapHelp", { count: SEO_MAX_PAGES })}
        >
          <Input
            ref={fileInput}
            id="seo-import-sitemap"
            type="file"
            className="min-w-0 truncate file:me-3 file:font-medium file:underline file:underline-offset-4"
            accept=".xml,application/xml,text/xml"
            aria-invalid={invalid || undefined}
            aria-describedby={
              invalid
                ? `${seoFieldHelpId("seo-import-sitemap")} seo-import-sitemap-error`
                : seoFieldHelpId("seo-import-sitemap")
            }
            onChange={(event) => void read(event.currentTarget)}
          />
          {invalid && (
            <p
              id="seo-import-sitemap-error"
              role="alert"
              className="text-destructive text-sm font-medium"
            >
              {t("sitemapInvalid")}
            </p>
          )}
          {hints.length > 0 && (
            <ul className="break-all text-sm">
              {hints.map((url) => (
                <li key={url}>
                  {url}
                  <input type="hidden" name="sitemapPageHints" value={url} />
                </li>
              ))}
            </ul>
          )}
        </SeoField>
      </div>
    </div>
  );
}
