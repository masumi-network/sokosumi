"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useForm } from "react-hook-form";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useScheduledTimeout } from "@/hooks/effects/use-scheduled-timeout";
import { cn } from "@/lib/utils";

import { ApiKeySuccessDisplay } from "./api-key-success-display";
import type { CreateApiKeyDialogProps, CreateApiKeyRequest } from "./types";
import {
  createApiKeySchema,
  DEFAULT_CREATE_FORM_VALUES,
  DIALOG_CLEANUP_TIMEOUT,
} from "./utils";

export function CreateApiKeyDialog({
  open,
  onOpenChange,
  onSuccess,
  createApiKey,
  testApiKey,
}: CreateApiKeyDialogProps) {
  const t = useTranslations("App.Account.ApiKeys");
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const cleanupTimeout = useScheduledTimeout();

  const schema = createApiKeySchema(t);

  const form = useForm<CreateApiKeyRequest>({
    resolver: zodResolver(schema),
    defaultValues: DEFAULT_CREATE_FORM_VALUES,
  });

  const { isSubmitting } = form.formState;
  const showingCredentials = createdKey !== null;
  // A pending create may still return the one-time key, so it cannot close either.
  const lockedOpen = showingCredentials || isSubmitting;

  const resetDialogState = () => {
    setCreatedKey(null);
    form.reset();
  };

  const onSubmit = async (values: CreateApiKeyRequest) => {
    const result = await createApiKey({
      name: values.name,
    });

    if (result.ok) {
      setCreatedKey(result.value.key);
      onSuccess(result);
      form.reset();
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    // One-time key must only dismiss via Done.
    if (!nextOpen && lockedOpen) {
      return;
    }

    onOpenChange(nextOpen);
    cleanupTimeout.cancel();

    if (nextOpen) {
      // Avoid re-showing a prior key if reopened during close animation.
      resetDialogState();
      return;
    }

    // Clear the one-time secret immediately; delay form reset for animation.
    setCreatedKey(null);
    cleanupTimeout.schedule(() => {
      form.reset();
    }, DIALOG_CLEANUP_TIMEOUT);
  };

  const handleSuccessClose = () => {
    cleanupTimeout.cancel();
    setCreatedKey(null);
    onOpenChange(false);
    cleanupTimeout.schedule(() => {
      form.reset();
    }, DIALOG_CLEANUP_TIMEOUT);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className={cn(
          "app-scrollbar max-h-[90dvh] overflow-y-auto overscroll-contain",
          lockedOpen && "[&>button]:hidden",
        )}
        onEscapeKeyDown={(event) => {
          if (lockedOpen) {
            event.preventDefault();
          }
        }}
        onPointerDownOutside={(event) => {
          if (lockedOpen) {
            event.preventDefault();
          }
        }}
        onInteractOutside={(event) => {
          if (lockedOpen) {
            event.preventDefault();
          }
        }}
      >
        {createdKey ? (
          <ApiKeySuccessDisplay
            apiKey={createdKey}
            onClose={handleSuccessClose}
            testApiKey={testApiKey}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("CreateDialog.title")}</DialogTitle>
              <DialogDescription>
                {t("CreateDialog.description")}
              </DialogDescription>
            </DialogHeader>

            <Form {...form}>
              <form
                onSubmit={form.handleSubmit(onSubmit)}
                className="space-y-4"
              >
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("CreateDialog.nameLabel")}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder={t("CreateDialog.namePlaceholder")}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => handleOpenChange(false)}
                    disabled={isSubmitting}
                  >
                    {t("CreateDialog.cancelButton")}
                  </Button>
                  <Button type="submit" loading={isSubmitting}>
                    {t("CreateDialog.createButton")}
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
