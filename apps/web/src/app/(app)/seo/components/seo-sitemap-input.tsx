"use client";

import { ChevronDown, Network, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { SeoField, seoFieldHelpId } from "./seo-form-fields";
import { SEO_MAX_PAGES } from "./seo-form-model";
import { SeoSetupStatus } from "./seo-setup-review";
import {
  importedSitemapHints,
  isSitemapLink,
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
  const [fileName, setFileName] = useState("");
  const hasFile = Boolean(fileName);
  const [hints, setHints] = useState<string[]>([]);
  const [invalid, setInvalid] = useState<
    "sitemapTooLarge" | "sitemapInvalid" | null
  >(null);
  const [linkLeft, setLinkLeft] = useState(false);
  const [editing, setEditing] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const fieldsId = useId();
  const value = manual ?? (hasFile ? "" : (detected ?? ""));
  const found = hasFile
    ? hints.length > 0
    : manual === undefined && Boolean(detected);
  const linkInvalid = Boolean(manual) && !isSitemapLink(manual ?? "", seed);
  const label = hasFile
    ? invalid
      ? "mapFileRejected"
      : hints.length
        ? "mapFile"
        : "sitemapReading"
    : manual !== undefined
      ? manual
        ? linkInvalid
          ? "mapCheckLink"
          : "mapCustom"
        : "mapAuto"
      : detected
        ? "mapDetected"
        : searching
          ? "mapSearching"
          : checked
            ? "mapMissing"
            : "mapAuto";
  const t = useTranslations("App.Seo.analysis");
  async function read(input: HTMLInputElement) {
    const file = input.files?.[0];
    setFileName(file?.name ?? "");
    setHints([]);
    setInvalid(null);
    input.setCustomValidity("");
    if (!file) return;
    // One source at a time: the file replaces a typed link.
    setManual(undefined);
    input.setCustomValidity(t("sitemapReading"));
    const reject = (problem: "sitemapTooLarge" | "sitemapInvalid") => {
      setInvalid(problem);
      input.setCustomValidity(t(problem));
    };
    if (file.size > MAX_SITEMAP_IMPORT_BYTES) return reject("sitemapTooLarge");
    try {
      const urls = importedSitemapHints(await file.text(), seed);
      if (file !== input.files?.[0]) return;
      setHints(urls);
      input.setCustomValidity("");
    } catch {
      if (file !== input.files?.[0]) return;
      reject("sitemapInvalid");
    }
  }
  /** One source at a time: a typed link replaces the file, also one still being read. */
  function typeLink(link: string) {
    setManual(link);
    removeFile();
  }
  function removeFile() {
    const input = fileInput.current;
    if (!input) return;
    input.value = "";
    void read(input);
  }
  return (
    <div
      className="space-y-3"
      // The browser cannot show its message on a closed field.
      onInvalidCapture={() => {
        setEditing(true);
        setLinkLeft(true);
      }}
    >
      <div className="text-muted-foreground flex min-w-0 items-start gap-2">
        {!found && <Network aria-hidden className="mt-0.5 size-4 shrink-0" />}
        <SeoSetupStatus found={found}>
          <button
            className="group flex max-w-full cursor-pointer flex-col items-start rounded-sm text-start hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            type="button"
            aria-expanded={editing}
            aria-controls={fieldsId}
            onClick={() => setEditing((open) => !open)}
          >
            <span className="flex items-center gap-2 text-foreground">
              <span>{t(label)}</span>
              <ChevronDown
                aria-hidden
                className="size-4 shrink-0 group-aria-expanded:rotate-180"
              />
            </span>
            <span className="sr-only">{t("mapOverride")}</span>
            {value && (
              <bdi className="max-w-full text-xs wrap-anywhere">{value}</bdi>
            )}
          </button>
        </SeoSetupStatus>
      </div>
      <div id={fieldsId} hidden={!editing} className="space-y-3">
        <SeoField
          id="seo-custom-sitemap"
          label={t("customSitemap")}
          help={t("customSitemapHelp")}
        >
          <Input
            ref={(input) =>
              input?.setCustomValidity(
                linkInvalid ? t("sitemapLinkInvalid") : "",
              )
            }
            id="seo-custom-sitemap"
            name="publicSitemapUrl"
            value={value}
            onChange={(event) => typeLink(event.target.value)}
            type="url"
            autoCorrect="off"
            // While the address is still being typed nothing is wrong with it yet.
            onBlur={() => setLinkLeft(true)}
            onInvalid={(event) => {
              if (!linkInvalid) return;
              event.preventDefault();
              setLinkLeft(true);
            }}
            aria-invalid={(linkInvalid && linkLeft) || undefined}
            aria-describedby={
              linkInvalid && linkLeft
                ? `${seoFieldHelpId("seo-custom-sitemap")} seo-custom-sitemap-error`
                : seoFieldHelpId("seo-custom-sitemap")
            }
          />
          {linkInvalid && linkLeft && (
            <p
              id="seo-custom-sitemap-error"
              role="alert"
              className="text-destructive text-sm font-medium wrap-anywhere"
            >
              {t("sitemapLinkInvalid")}
            </p>
          )}
        </SeoField>
        <SeoField
          id="seo-import-sitemap"
          label={t("importSitemap")}
          help={
            hints.length
              ? t("importSitemapHelp", { count: SEO_MAX_PAGES })
              : t("importSitemapHint")
          }
        >
          {/* The browser writes its own button and "no file chosen" in its own language, so ours stand in for them. */}
          <input
            ref={fileInput}
            id="seo-import-sitemap"
            type="file"
            className="peer sr-only"
            accept=".xml,application/xml,text/xml"
            aria-invalid={Boolean(invalid) || undefined}
            aria-describedby={
              invalid
                ? `${seoFieldHelpId("seo-import-sitemap")} seo-import-sitemap-error`
                : seoFieldHelpId("seo-import-sitemap")
            }
            onChange={(event) => void read(event.currentTarget)}
          />
          <label
            htmlFor="seo-import-sitemap"
            className={cn(
              buttonVariants({ variant: "outline", size: "sm" }),
              "w-fit cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background pointer-coarse:min-h-11",
            )}
          >
            <Upload aria-hidden />
            {t(hasFile ? "sitemapReplace" : "sitemapChoose")}
          </label>
          {hasFile ? (
            <p className="text-sm wrap-anywhere">
              <bdi>{fileName}</bdi>
            </p>
          ) : null}
          {invalid && (
            <p
              id="seo-import-sitemap-error"
              role="alert"
              className="text-destructive text-sm font-medium wrap-anywhere"
            >
              {t(invalid)}
            </p>
          )}
          {hasFile && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                removeFile();
                fileInput.current?.focus();
              }}
            >
              {t("sitemapRemove")}
            </Button>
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
