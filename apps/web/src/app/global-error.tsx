"use client";

import { useSyncExternalStore } from "react";
import { useGlobalRouteError } from "@/hooks/effects/use-report-route-error";
import { useMediaQuery } from "@/hooks/use-media-query";
import { shouldReportRouteError } from "@/lib/sentry/report-route-error";
import { isStaleDeploymentError } from "@/lib/utils/deployment-refresh";

const nextErrorBodyStyles = `
body{color:#000;background:#fff;margin:0;font-family:system-ui,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
@media (prefers-color-scheme:dark){body{color:#fff;background:#0c0c0c}}
.page{min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:1.5rem}
.card{width:100%;max-width:28rem;padding:1.5rem;border:1px solid #e0e0e0;border-radius:0.75rem}
@media (prefers-color-scheme:dark){.card{border-color:#333}}
.card h1{font-size:1.125rem;font-weight:600;margin:0 0 0.5rem}
.card p{margin:0 0 0.5rem;opacity:0.7}
.error-id{font-size:0.75rem;user-select:all;cursor:text}
.actions{display:flex;flex-direction:column;gap:0.75rem;margin-top:1rem}
.actions button,.actions a{display:block;width:100%;padding:0.5rem 0.75rem;border-radius:0.375rem;font:inherit;text-align:center;text-decoration:none;cursor:pointer;box-sizing:border-box}
.actions button:focus-visible,.actions a:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.actions button{border:0;background:#111;color:#fff}
@media (prefers-color-scheme:dark){.actions button{background:#fff;color:#111}}
.actions a{border:1px solid #e0e0e0;color:inherit}
@media (prefers-color-scheme:dark){.actions a{border-color:#333}}
body[data-theme="light"] .card,body[data-theme="light"] .actions a{border-color:#e0e0e0}
body[data-theme="light"] .actions button{background:#111;color:#fff}
body[data-theme="dark"] .card,body[data-theme="dark"] .actions a{border-color:#333}
body[data-theme="dark"] .actions button{background:#fff;color:#111}
`;

const subscribeNoop = () => () => {};

function readStoredTheme(): string | null | undefined {
  try {
    return localStorage.getItem("theme");
  } catch {
    // localStorage may be unavailable
    return undefined;
  }
}

function getServerStoredTheme(): undefined {
  return undefined;
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const shouldReload = useGlobalRouteError(error);
  const storedTheme = useSyncExternalStore(
    subscribeNoop,
    readStoredTheme,
    getServerStoredTheme,
  );
  const prefersDark = useMediaQuery("(prefers-color-scheme: dark)");

  if (!shouldReload && isStaleDeploymentError(error?.message ?? "")) {
    return null;
  }

  let bodyStyle: { background: string; color: string } | undefined;
  let resolvedTheme: "dark" | "light" | undefined;
  if (storedTheme !== undefined) {
    const isDark =
      storedTheme === "dark" || (storedTheme !== "light" && prefersDark);
    resolvedTheme = isDark ? "dark" : "light";
    bodyStyle = {
      background: isDark ? "#0c0c0c" : "#fff",
      color: isDark ? "#fff" : "#000",
    };
  }

  return (
    <html lang="en">
      <body data-theme={resolvedTheme} style={bodyStyle}>
        <style dangerouslySetInnerHTML={{ __html: nextErrorBodyStyles }} />
        <main className="page">
          <div className="card">
            <h1>Unable to load this page</h1>
            <p>Reload to try again, or return to the app.</p>
            {shouldReportRouteError(error) ? (
              <p>Our team has been notified.</p>
            ) : null}
            {error.digest ? (
              <p className="error-id">Error ID: {error.digest}</p>
            ) : null}
            <div className="actions">
              <button onClick={reset} type="button">
                Try again
              </button>
              <a href="/">Go to app</a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
