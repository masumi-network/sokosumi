"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import type { ApiKeyRecord } from "@/app/developer/components/api-keys/types";
import { authClient } from "@/lib/auth/auth.client";

/**
 * Loads the developer API keys list on mount and exposes refresh and state
 * updates for `useApiKeys`.
 */
export function useApiKeysList(t: (key: "Messages.loadError") => string) {
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(
    async (isInitial = false) => {
      if (isInitial) {
        setIsInitialLoading(true);
      }
      setError(null);

      try {
        const result = await authClient.apiKey.list();
        if (result.data) {
          // Sokosumi's own key for carrying Buzz messages: not the person's to
          // manage (removing it would only make the bridge mint another).
          setApiKeys(
            result.data.apiKeys.filter(
              (key) =>
                (key.metadata as { purpose?: unknown } | null)?.purpose !==
                "buzz-bridge",
            ),
          );
        } else {
          const errorMessage = t("Messages.loadError");
          setError(errorMessage);
          toast.error(errorMessage);
        }
      } catch {
        const errorMessage = t("Messages.loadError");
        setError(errorMessage);
        toast.error(errorMessage);
      } finally {
        if (isInitial) {
          setIsInitialLoading(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    refresh(true);
  }, [refresh]);

  return {
    apiKeys,
    setApiKeys,
    isInitialLoading,
    error,
    refresh,
  };
}
