import type { NewsletterSendingDomain } from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { z } from "zod";

const domainConnectResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    value: z
      .object({
        providerName: z.string().min(1),
        applyUrl: z.url({ protocol: /^https$/ }),
      })
      .nullable(),
  }),
  z.object({
    ok: z.literal(false),
    error: z.object({ message: z.string() }),
  }),
]);

export function useDomainConnect(
  projectId: string,
  domain: NewsletterSendingDomain,
  enabled: boolean,
) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  const query = useQuery({
    // Only what the apply URL depends on: a check that changes neither must
    // not look the provider up again.
    queryKey: [
      "newsletter-domain-connect",
      projectId,
      domain.id,
      domain.status === "VERIFIED",
      domain.dnsRecords.map(
        (record) => `${record.type}:${record.name}:${record.value}`,
      ),
    ],
    queryFn: async ({ signal }) => {
      const response = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/newsletter/sending-domain/domain-connect`,
        { cache: "no-store", signal },
      ).catch(() => {
        throw new Error(t("errors.generic"));
      });
      const parsed = domainConnectResultSchema.safeParse(
        await response.json().catch(() => null),
      );
      if (!parsed.success) throw new Error(t("errors.generic"));
      const result = parsed.data;
      if (!result.ok) {
        throw new Error(result.error.message);
      }
      if (!response.ok) throw new Error(t("errors.generic"));
      return result.value;
    },
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Survives a retry, so the records stay as they are while it runs.
  const discovered = query.error ? null : (query.data ?? null);
  return {
    data: query.data,
    error: query.error,
    isFetching: query.isFetching,
    refetch: query.refetch,
    provider: query.isFetching ? null : discovered,
  };
}
