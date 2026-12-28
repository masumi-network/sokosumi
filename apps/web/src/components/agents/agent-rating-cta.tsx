"use client";

import { Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AgentRatingForm } from "@/components/agents/agent-rating-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface AgentRatingCTAProps {
  agentId: string;
  existingRating?: {
    rating: number;
    comment: string | null;
  } | null;
  className?: string;
  disabled?: boolean;
}

export function AgentRatingCTA({
  agentId,
  existingRating,
  className,
  disabled,
}: AgentRatingCTAProps) {
  const t = useTranslations("Components.Agents.Rating");
  const [isOpen, setIsOpen] = useState(false);

  const handleSuccess = () => {
    setIsOpen(false);
  };

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="icon"
          className={cn(className, "size-10 md:size-8")}
          disabled={disabled}
          aria-label={existingRating ? t("updateRating") : t("submitRating")}
        >
          <Star
            aria-hidden="true"
            fill={existingRating ? "currentColor" : "none"}
            className="size-4"
          />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {existingRating ? t("updateRating") : t("submitRating")}
          </DialogTitle>
        </DialogHeader>
        <AgentRatingForm
          agentId={agentId}
          existingRating={existingRating?.rating ?? null}
          existingComment={existingRating?.comment ?? null}
          onSuccess={handleSuccess}
        />
      </DialogContent>
    </Dialog>
  );
}
