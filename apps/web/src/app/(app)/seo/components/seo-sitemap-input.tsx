"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { SeoField, seoFieldHelpId } from "./seo-form-fields";
import { SEO_MAX_PAGES } from "./seo-form-model";
import {
  importedSitemapHints,
  MAX_SITEMAP_IMPORT_BYTES,
} from "./seo-sitemap-model";

export function SeoSitemapInput({
  seed,
  detected,
  searching,
  checked,
  optionsOpen,
}: {
  seed: string;
  detected?: string;
  searching?: boolean;
  checked?: boolean;
  optionsOpen?: boolean;
}) {
  const [manual, setManual] = useState<string>();
  const [hasFile, setHasFile] = useState(false);
  const [editing, setEditing] = useState(false);
  const value = manual ?? (hasFile ? "" : (detected ?? ""));
  const open =
    editing || optionsOpen !== false || manual !== undefined || hasFile;
  const t = useTranslations("App.Seo.analysis");
  const [hints, setHints] = useState<string[]>([]);
  const [invalid, setInvalid] = useState(false);
  async function read(input: HTMLInputElement) {
    const file = input.files?.[0];
    setHasFile(Boolean(file));
    setHints([]);
    setInvalid(false);
    input.setCustomValidity("");
    if (!file) return;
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
  return (
    <div className="space-y-3">
      <div className="text-muted-foreground flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs">
        <div role="status" className="min-w-0 break-all">
          {hasFile ? (
            t("mapFile")
          ) : manual !== undefined ? (
            manual ? (
              t("mapCustom")
            ) : (
              t("mapAuto")
            )
          ) : detected ? (
            <>
              <span className="text-foreground font-medium">
                {t("mapDetected")}
              </span>{" "}
              <bdi>{detected}</bdi>
            </>
          ) : searching ? (
            t("mapSearching")
          ) : checked ? (
            t("mapMissing")
          ) : (
            t("mapAuto")
          )}
        </div>
        {!open && (
          <button
            className="text-foreground underline underline-offset-2"
            type="button"
            onClick={() => setEditing(true)}
          >
            {t("mapOverride")}
          </button>
        )}
      </div>
      <div hidden={!open} className="space-y-3">
        <SeoField
          id="seo-custom-sitemap"
          label={t("customSitemap")}
          help={t("customSitemapHelp")}
        >
          <Input
            id="seo-custom-sitemap"
            name="publicSitemapUrl"
            value={value}
            onChange={(event) => setManual(event.target.value)}
            type="url"
            aria-describedby={seoFieldHelpId("seo-custom-sitemap")}
          />
        </SeoField>
        <SeoField
          id="seo-import-sitemap"
          label={t("importSitemap")}
          help={t("importSitemapHelp", { count: SEO_MAX_PAGES })}
        >
          <Input
            id="seo-import-sitemap"
            type="file"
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
