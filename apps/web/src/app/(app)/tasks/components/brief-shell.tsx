"use client";

import { ArrowUpRight, ChevronDown, FileText } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import { cn } from "@/lib/utils";

const MAX_EXAMPLES = 6;

export interface BriefExampleItem {
  key: string;
  href: string;
  name: string;
  /** Set when the example is an image that can show itself. */
  imageSrc: string | null;
}

/**
 * The card on top of a new Task that introduces who will do it: face, name,
 * a line of facts, what it does, and what it sends back. The caller fills the
 * middle with what to tell it.
 */
export function BriefShell({
  label,
  avatar,
  name,
  facts,
  profileHref,
  lead,
  examples,
  children,
}: {
  label: string;
  avatar: ReactNode;
  name: string;
  facts: string[];
  profileHref: string;
  lead: string;
  examples: BriefExampleItem[];
  children?: ReactNode;
}) {
  const t = useTranslations("App.Tasks.AgentBrief");
  const [isCollapsed, setIsCollapsed] = useState(false);
  const contentId = useId();
  const shownExamples = examples.slice(0, MAX_EXAMPLES);

  return (
    <section
      aria-label={label}
      className="bg-card-background mb-4 flex flex-col gap-3 rounded-lg p-4"
    >
      <div className="relative flex items-center gap-3">
        {avatar}
        <div className="min-w-0 flex-1">
          <Link
            href={profileHref}
            target="_blank"
            rel="noopener noreferrer"
            className="group/profile relative z-10 inline-flex max-w-full items-center gap-0.5 rounded-sm text-sm font-semibold hover:underline hover:underline-offset-2"
          >
            <span className="truncate">{name}</span>
            <ArrowUpRight
              className="text-muted-foreground group-hover/profile:text-foreground size-3.5 shrink-0"
              aria-hidden
            />
            <span className="sr-only">{t("opensInNewTab")}</span>
          </Link>
          {facts.length > 0 ? (
            <p className="text-muted-foreground truncate text-xs">
              {facts.join(" · ")}
            </p>
          ) : null}
        </div>
        {/* The whole row toggles; the name stays a link above it. */}
        <button
          type="button"
          aria-expanded={!isCollapsed}
          aria-controls={contentId}
          aria-label={isCollapsed ? t("expand") : t("collapse")}
          onClick={() => setIsCollapsed((collapsed) => !collapsed)}
          className="text-muted-foreground hover:text-foreground -mr-1 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md after:absolute after:inset-0 after:content-['']"
        >
          <ChevronDown
            className={cn(
              "size-4 transition-transform",
              !isCollapsed && "rotate-180",
            )}
            aria-hidden
          />
        </button>
      </div>

      <div id={contentId} hidden={isCollapsed} className="flex flex-col gap-3">
        {lead ? (
          <p className="line-clamp-3 text-sm text-pretty">{lead}</p>
        ) : null}

        {children}

        {shownExamples.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-muted-foreground text-xs">
              {t("examplesTitle")}
            </p>
            <ul className="app-scrollbar -mx-1 flex gap-2.5 overflow-x-auto px-1 pb-1">
              {shownExamples.map((example) => (
                <li key={example.key} className="shrink-0">
                  <BriefExample
                    example={example}
                    openLabel={t("openExample", { name: example.name })}
                  />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** The square tile an avatar sits in, so every brief lines up. */
export function BriefAvatarTile({ children }: { children: ReactNode }) {
  return (
    <span className="border-border bg-background flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border">
      {children}
    </span>
  );
}

/** One example sent back: images show themselves, files show a card. */
function BriefExample({
  example,
  openLabel,
}: {
  example: BriefExampleItem;
  openLabel: string;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const imageSrc = imageFailed ? null : example.imageSrc;
  return (
    <a
      href={example.href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={openLabel}
      className="border-border bg-background hover:bg-accent flex w-36 flex-col overflow-hidden rounded-md border transition-colors"
    >
      <span className="bg-muted flex h-24 items-center justify-center overflow-hidden">
        {imageSrc ? (
          // Hosted on any host; next/image would need each host allow-listed.
          <img
            src={imageSrc}
            alt=""
            loading="lazy"
            onError={() => setImageFailed(true)}
            className="size-full object-cover"
          />
        ) : (
          <FileText className="text-muted-foreground size-6" aria-hidden />
        )}
      </span>
      <span className="text-muted-foreground truncate px-2 py-1.5 text-xs">
        {example.name}
      </span>
    </a>
  );
}
