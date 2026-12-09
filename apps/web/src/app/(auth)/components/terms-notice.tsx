import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import type { AuthMode } from "@/auth/components/auth-flow";
import type { OAuthRequestBrand } from "@/lib/auth/auth.utils";
import { LEGAL_URLS } from "@/lib/constants/legal-urls";

function legalLink(href: string) {
  return (chunks: ReactNode) => (
    <Link
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      // One line per link: a phone broke "Terms / of Service" mid-name.
      className="whitespace-nowrap underline hover:text-foreground"
    >
      {chunks}
    </Link>
  );
}

/**
 * Every way of creating an account accepts the terms, so one line under the
 * methods says so; no method asks for a tick. Log in says "continuing": its
 * readers already have an account.
 */
export default function TermsNotice({
  mode,
  brand,
}: {
  mode: AuthMode;
  brand?: OAuthRequestBrand | undefined;
}) {
  const t = useTranslations("Auth.TermsNotice");

  return (
    <p className="text-center text-xs text-balance text-muted-foreground">
      {t.rich(mode === "signIn" ? "signIn" : "text", {
        terms: legalLink(
          brand === "cmo" ? LEGAL_URLS.CMO_TERMS : LEGAL_URLS.TERMS_OF_SERVICE,
        ),
        privacy: legalLink(
          brand === "cmo" ? LEGAL_URLS.CMO_PRIVACY : LEGAL_URLS.PRIVACY_POLICY,
        ),
      })}
    </p>
  );
}
