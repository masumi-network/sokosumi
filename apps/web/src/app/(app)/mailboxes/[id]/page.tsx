import type { Metadata } from "next";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("title") };
}

/** Beside the list, while no thread is open; `@list` decides who may be here. */
export default async function MailboxPage() {
  await connection();
  const t = await getTranslations("App.Mailboxes");
  return (
    <p className="text-muted-foreground py-24 text-center text-sm">
      {t("selectThread")}
    </p>
  );
}
