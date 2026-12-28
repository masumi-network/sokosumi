import { hasCoreApiOAuthScope, isCmoMcpOnlyOAuthScope } from "@sokosumi/utils";
import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { CoreAuthReadRetry } from "@/components/auth/core-auth-read-retry";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getOAuthClientPublic, getSession } from "@/lib/auth/auth.server";
import {
  buildSignedOAuthQueryFromSearchParams,
  readSearchParams,
  serializeOAuthSearchParams,
} from "@/lib/auth/auth.utils";

import { ConsentActions } from "./consent-actions";
import { ConsentDetails } from "./consent-details";

export const instant = false;

interface ConsentPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ConsentPage({ searchParams }: ConsentPageProps) {
  const t = await getTranslations("App.Account.OAuthConsent");
  const tError = await getTranslations("App.Error");
  const oauthSearchParams = await readSearchParams(searchParams);

  const client_id = oauthSearchParams.get("client_id");
  const redirectQuery = serializeOAuthSearchParams(oauthSearchParams);
  const signedOAuthQuery =
    buildSignedOAuthQueryFromSearchParams(oauthSearchParams);
  const scope = oauthSearchParams.get("scope");
  const requestsCoreApi = hasCoreApiOAuthScope(scope);
  const requestsCmoMcpOnly = isCmoMcpOnlyOAuthScope(scope);
  // Read from the signed query, not the raw one. Core verifies the signature
  // when the person answers; a tampered value fails there.
  const redirectUri = new URLSearchParams(signedOAuthQuery).get("redirect_uri");

  if (!client_id) {
    return (
      <div className="container mx-auto max-w-md py-8">
        <Card>
          <CardHeader>
            <CardTitle>
              <h1>{t("invalidRequest.title")}</h1>
            </CardTitle>
            <CardDescription>{t("invalidRequest.description")}</CardDescription>
          </CardHeader>
          <CardFooter>
            <Button asChild variant="outline" className="w-full">
              <Link href="/">{tError("goApp")}</Link>
            </Button>
          </CardFooter>
        </Card>
      </div>
    );
  }

  const session = await getSession();

  if (!session?.session) {
    redirect(redirectQuery ? `/signin?${redirectQuery}` : "/signin");
  }

  const clientResult = await getOAuthClientPublic(client_id);

  if (clientResult.isErr()) {
    return (
      <div className="container mx-auto max-w-md py-8">
        <CoreAuthReadRetry
          description={t("loadError.description")}
          retryLabel={t("loadError.retry")}
          title={t("loadError.title")}
        />
      </div>
    );
  }

  const client = clientResult.value;

  if (!client) {
    return (
      <div className="container mx-auto max-w-md py-8">
        <Card>
          <CardHeader>
            <CardTitle>
              <h1>{t("clientNotFound.title")}</h1>
            </CardTitle>
            <CardDescription>
              {t("clientNotFound.descriptionWithId", { clientId: client_id })}
            </CardDescription>
          </CardHeader>
          <CardFooter>
            <Button asChild variant="outline" className="w-full">
              <Link href="/">{tError("goApp")}</Link>
            </Button>
          </CardFooter>
        </Card>
      </div>
    );
  }

  if (requestsCmoMcpOnly) {
    return (
      <div className="container mx-auto max-w-md py-6">
        <Card className="border-foreground bg-card rounded-2xl border-2 shadow-none">
          <CardHeader className="border-border border-b pb-5">
            <div className="flex items-start gap-4">
              <div className="border-foreground bg-muted flex size-14 shrink-0 items-center justify-center rounded-full border-2 p-1.5">
                <Image
                  alt=""
                  className="size-11 object-contain"
                  height={44}
                  priority
                  src="/images/logos/cmo-cuso-friendly.svg"
                  width={44}
                />
              </div>
              <div className="min-w-0 space-y-1">
                <CardTitle className="text-xl font-semibold tracking-tight">
                  <h1>{t("cmoTitle")}</h1>
                </CardTitle>
                <CardDescription className="text-sm leading-snug">
                  {t("descriptionWithCmoMcp")}
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-5 pt-5">
            <ConsentDetails
              clientName={client.client_name || client.client_id || client_id}
              scope={scope}
              redirectUri={redirectUri}
              selfRegistered={client.selfRegistered}
            />

            <ConsentActions cmoBranded oauthQuery={signedOAuthQuery} />
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-md py-8">
      <Card>
        <CardHeader>
          <CardTitle>
            <h1>{t("title")}</h1>
          </CardTitle>
          <CardDescription>
            {requestsCoreApi ? t("descriptionWithApi") : t("description")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <ConsentDetails
            clientName={client.client_name || client.client_id || client_id}
            scope={scope}
            redirectUri={redirectUri}
            selfRegistered={client.selfRegistered}
          />

          <ConsentActions oauthQuery={signedOAuthQuery} />
        </CardContent>
      </Card>
    </div>
  );
}
