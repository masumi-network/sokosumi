import { Loader2 } from "lucide-react";
import { getTranslations } from "next-intl/server";

/**
 * What a new account sees while the gate reads its workspaces: the setup
 * frame and a spinner, not a blank page. Same open layout as the gate.
 */
export default async function WorkspaceGateLoading() {
  const t = await getTranslations("WorkspaceGate");

  // No live region: a fallback mounts with its text, which screen readers
  // need not announce, and an empty region filled later needs client state.
  // The heading is what a reader lands on.
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-8 py-12 text-center">
      <header className="flex flex-col gap-2">
        <h1 className="text-foreground text-3xl font-light tracking-tight text-balance">
          {t("loadingTitle")}
        </h1>
        <p className="text-muted-foreground text-sm text-pretty">
          {t("loadingDescription")}
        </p>
      </header>
      <Loader2
        aria-hidden
        className="text-muted-foreground size-6 animate-spin motion-reduce:animate-pulse"
      />
    </div>
  );
}
