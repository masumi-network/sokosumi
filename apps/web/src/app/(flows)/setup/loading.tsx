import { Loader2 } from "lucide-react";
import { getTranslations } from "next-intl/server";

/**
 * What a new account sees while the gate reads its workspaces: the setup
 * frame and a spinner, not a blank page. Same open layout as the gate.
 */
export default async function WorkspaceGateLoading() {
  const t = await getTranslations("WorkspaceGate");

  // The heading stays out of the live region; the status line under it is
  // the polite announcement, with no busy state to hold it back.
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-8 py-12 text-center">
      <header className="flex flex-col gap-2">
        <h1 className="text-foreground text-3xl font-light tracking-tight text-balance">
          {t("loadingTitle")}
        </h1>
        <p role="status" className="text-muted-foreground text-sm text-pretty">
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
