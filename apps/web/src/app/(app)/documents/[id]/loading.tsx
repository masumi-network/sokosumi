import { useTranslations } from "next-intl";

import { Skeleton } from "@/components/ui/skeleton";

export default function DocumentLoading() {
  const t = useTranslations("Components.Ui");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="mx-auto flex w-full max-w-[720px] flex-col gap-4 py-4"
    >
      <span className="sr-only">{t("loading")}</span>
      <Skeleton aria-hidden className="h-9 w-2/3" />
      <Skeleton aria-hidden className="h-4 w-full" />
      <Skeleton aria-hidden className="h-4 w-5/6" />
      <Skeleton aria-hidden className="h-4 w-4/5" />
    </div>
  );
}
