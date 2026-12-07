import type {
  StudioLogoPosition,
  StudioProduct,
  StudioProductPhoto,
  StudioWebsiteDraft,
} from "@sokosumi/core-client";
import { Globe } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { useStudioWebsiteDraftRequest } from "@/hooks/effects/use-studio-website-draft-request";
import { prepareStudioWebsiteDraft } from "@/lib/actions/image-studio/brand-kit";
import { cn } from "@/lib/utils";

import type { StudioBatchProduct } from "./studio-batch";
import { StudioBrandKitDialog } from "./studio-brand-kit";
import { StudioProductCatalogDialog } from "./studio-product-catalog";
import {
  STUDIO_TOOLBAR_LABEL_CLASS,
  StudioToolbarTip,
} from "./studio-project-toolbar";

export function StudioWebsiteTools({
  canUseProduct,
  onLogoChange,
  onUseBatch,
  onUseProduct,
  projectId,
  websiteUrl,
}: {
  canUseProduct: boolean;
  onLogoChange: (
    logo: string | null,
    position: StudioLogoPosition | null,
  ) => void;
  onUseBatch: (products: StudioBatchProduct[]) => void;
  onUseProduct: (
    product: StudioProduct,
    photo: StudioProductPhoto | null,
  ) => void;
  projectId: string;
  websiteUrl?: string | null;
}) {
  const t = useTranslations("App.Studio.WebsiteDraft");
  const [draft, setDraft] = useState<StudioWebsiteDraft | null>(null);
  const [message, setMessage] = useState<"partial" | "empty" | "error" | null>(
    null,
  );
  const [pending, startTransition] = useTransition();
  const ready = Boolean(draft?.brandCopy || draft?.products || draft?.visual);

  function prepare() {
    if (pending) return;
    startTransition(async () => {
      setMessage(null);
      try {
        const result = await prepareStudioWebsiteDraft({ projectId });
        const brandCopy =
          result.brandCopy?.summary ||
          result.brandCopy?.lines.length ||
          result.brandCopy?.tone ||
          result.brandCopy?.audience?.length
            ? result.brandCopy
            : null;
        const products = result.products?.length ? result.products : null;
        const visual = result.visual ?? null;
        const unavailable =
          result.brandCopy === null || result.products === null;
        setDraft({ brandCopy, products, visual });
        if (!brandCopy && !products && !visual)
          setMessage(unavailable ? "error" : "empty");
        else if (unavailable) setMessage("partial");
      } catch {
        setMessage("error");
      }
    });
  }

  function reviewVisual(part: "logo" | "look") {
    setDraft((current) => {
      if (!current?.visual) return current;
      const visual =
        part === "logo"
          ? { ...current.visual, logo: null }
          : { ...current.visual, colors: [], fonts: [] };
      return {
        ...current,
        visual:
          visual.logo || visual.colors.length || visual.fonts.length
            ? visual
            : null,
      };
    });
  }

  useStudioWebsiteDraftRequest(projectId, websiteUrl, prepare);

  return (
    <>
      {websiteUrl ? (
        <StudioToolbarTip label={t("prepare")}>
          <Button
            loading={pending}
            onClick={prepare}
            size="sm"
            type="button"
            variant="outline"
          >
            <Globe aria-hidden />
            <span className={STUDIO_TOOLBAR_LABEL_CLASS}>{t("prepare")}</span>
          </Button>
        </StudioToolbarTip>
      ) : null}
      <StudioBrandKitDialog
        disabled={pending}
        onLogoChange={onLogoChange}
        onWebsiteCopyReviewed={() =>
          setDraft((current) => current && { ...current, brandCopy: null })
        }
        projectId={projectId}
        websiteCopy={draft?.brandCopy}
        websiteVisual={draft?.visual}
        onWebsiteVisualReviewed={reviewVisual}
        websiteUrl={websiteUrl}
      />
      <StudioProductCatalogDialog
        canUseProduct={canUseProduct}
        disabled={pending}
        onUseBatch={onUseBatch}
        onUseProduct={onUseProduct}
        onWebsiteProductsReviewed={() =>
          setDraft((current) => current && { ...current, products: null })
        }
        projectId={projectId}
        websiteProducts={draft?.products}
        websiteUrl={websiteUrl}
      />
      {pending || message || ready ? (
        <p
          // The review buttons already say suggestions are ready, so that
          // state is announced to screen readers only.
          className={cn(
            "order-last flex basis-full justify-end",
            !pending && !message && "sr-only",
          )}
          role="status"
        >
          {/* Its own surface: the row floats over the sample-ad wall. */}
          <span className="bg-background text-muted-foreground rounded-md px-2 py-1 text-xs">
            {t(pending ? "preparing" : (message ?? "ready"))}
          </span>
        </p>
      ) : null}
    </>
  );
}
