"use client";

import { X, XCircle } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DialogClose } from "@/components/ui/dialog";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { PREPROD } from "@/lib/network/network-choice";
import { cn } from "@/lib/utils";

interface CancelCardProps {
  className?: string;
}

export default function CancelCard({ className }: CancelCardProps) {
  const t = useTranslations("App.Credits.Cancel");
  const isPreprod = useCoreNetwork() === PREPROD;

  return (
    <Card className={cn("text-center", className)}>
      <CardHeader>
        <div className="absolute top-2 right-2">
          <DialogClose asChild>
            <Button variant="ghost" size="icon" aria-label={t("close")}>
              <X />
            </Button>
          </DialogClose>
        </div>
        <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-quinary">
          <XCircle className="size-6 text-semantic-destructive" />
        </div>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild>
          <Link
            href="/billing?tab=credits"
            prefetch={isPreprod ? false : undefined}
          >
            {t("backToCredits")}
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}
