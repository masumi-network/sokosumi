"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  buildOrganizationMetadataWithUrl,
  normalizeWebsiteUrl,
  ORGANIZATION_LOGO_ALLOWED_MIME_TYPES,
  ORGANIZATION_LOGO_MAX_SIZE_BYTES,
} from "@sokosumi/utils";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CloudUpload,
  Copy,
  ImageOff,
  Info,
  Link2,
  Loader2,
  RotateCw,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Control, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod";

import { useWorkspaceSwitcher } from "@/app/components/user-avatar/workspace-switcher";
import {
  DESIGN_MD_TRANSLATION_NAMESPACE,
  type DesignMdOwner,
} from "@/components/design-md/types";
import { useDesignMdGeneration } from "@/components/design-md/use-design-md-generation";
import { OrganizationLogoUploadField } from "@/components/organizations/organization-logo-upload-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  FileUpload,
  FileUploadDropzone,
  FileUploadTrigger,
} from "@/components/ui/file-upload";
import {
  Form,
  FormControl,
  FormErrorText,
  FormField,
  FormItem,
  FormLabel,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { useScheduledTimeout } from "@/hooks/effects/use-scheduled-timeout";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  createOrganizationWorkspaceAction,
  inviteOrganizationMembersBulk,
} from "@/lib/actions/organization/action";
import { createOrganizationInviteLink } from "@/lib/actions/organization/invite-link-action";
import { resolveOrganizationSiteIcon } from "@/lib/actions/organization/site-icon-action";
import { authClient } from "@/lib/auth/auth.client";
import {
  ORGANIZATION_LOGO_ACCEPT,
  ORGANIZATION_LOGO_UPLOAD_CLIENT_TIMEOUT_MS,
} from "@/lib/constants/organization-logo";
import type { PersistedDesignMd } from "@/lib/services/design-md.service";
import {
  ClientTimeoutError,
  raceWithTimeout,
} from "@/lib/utils/race-with-timeout";
import { stripInlineMarkdown } from "@/lib/utils/strip-markdown";
import {
  cleanupOwnedLogoBestEffort,
  getUserFileUploadErrorMessage,
  uploadOwnedLogoDirect,
} from "@/lib/utils/user-file-upload.client";
import { sweepWorkspace } from "@/lib/workspace-sweep";

const TOTAL_STEPS = 4;
/**
 * Index of the terminal step. Setup ends with the brand guidelines; this step
 * only confirms the result and offers invites, so it has no way back.
 */
const SUCCESS_STEP = 3;
const COPIED_RESET_MS = 2000;

function getDomainLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

interface DetailsFormValues {
  name: string;
  url: string;
}

/**
 * The 96px hero tile on step 1. It fills with the organization's initial as the
 * name is typed, so the object exists before we finish asking for it — the same
 * tile then carries the fetched favicon on step 2. `useWatch` keeps the
 * keystroke re-render scoped to this tile instead of the whole wizard.
 */
function OrgInitialTile({ control }: { control: Control<DetailsFormValues> }) {
  const name = useWatch({ control, name: "name" })?.trim() ?? "";

  return (
    <div className="bg-muted flex size-24 items-center justify-center rounded-lg border transition-colors duration-200">
      {name ? (
        <span className="text-muted-foreground text-4xl leading-none font-semibold tracking-tight">
          {name.charAt(0).toUpperCase()}
        </span>
      ) : (
        <Building2 className="text-muted-foreground size-8" />
      )}
    </div>
  );
}

interface CreateOrganizationWizardProps {
  open: boolean;
  onOpenChange: Dispatch<SetStateAction<boolean>>;
  /**
   * After the organization exists, Finish or dismiss hands off here. The
   * wizard stays open on its ready step until the caller navigates away, so
   * nothing behind it shows while the app loads.
   */
  onOrganizationReady?: (organizationId: string) => void;
}

/**
 * What the saved brand guidelines say, in plain words: colour swatches, fonts,
 * tone and voice. Rows the guidelines leave out are skipped; with none, one
 * line says they are saved.
 */
function BrandLookSummary({ look }: { look: PersistedDesignMd["look"] }) {
  const t = useTranslations(
    "Components.Organizations.CreateOrganizationWizard",
  );
  const rows = [
    look?.colors.length
      ? {
          label: t("Brand.colors"),
          value: (
            <span className="flex flex-wrap gap-1.5">
              {look.colors.map((color) => (
                <span
                  key={color}
                  title={color}
                  className="border-border size-5 rounded-md border"
                  style={{ backgroundColor: color }}
                >
                  <span className="sr-only">{color}</span>
                </span>
              ))}
            </span>
          ),
        }
      : null,
    look?.fonts.length
      ? { label: t("Brand.fonts"), value: look.fonts.join(", ") }
      : null,
    look?.tone ? { label: t("Brand.tone"), value: look.tone } : null,
    look?.voice
      ? {
          label: t("Brand.voice"),
          value: <BrandVoice voice={stripInlineMarkdown(look.voice)} />,
        }
      : null,
  ].filter((row) => row !== null);

  if (rows.length === 0) {
    return (
      <p className="text-muted-foreground mx-auto max-w-[46ch] text-sm text-balance">
        {t("Brand.noSummary")}
      </p>
    );
  }

  return (
    <dl className="bg-card-background mx-auto w-full max-w-sm divide-y rounded-xl border text-left text-sm">
      {rows.map((row) => (
        <div key={row.label} className="flex items-start gap-4 px-4 py-3">
          <dt className="text-muted-foreground w-24 shrink-0">{row.label}</dt>
          <dd className="min-w-0 break-words">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Longest voice shown whole, in characters as read (graphemes); a longer one
 * opens from a preview this long.
 */
const VOICE_PREVIEW_CHARS = 48;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The voice can be a paragraph, which would push the settings hint and the
 * step's actions out of view. A long one shows its first words and opens in
 * place with a native disclosure, so a tap or the keyboard reads all of it.
 */
function BrandVoice({ voice }: { voice: string }) {
  const t = useTranslations(
    "Components.Organizations.CreateOrganizationWizard",
  );
  const graphemes = Array.from(GRAPHEMES.segment(voice), (g) => g.segment);
  if (graphemes.length <= VOICE_PREVIEW_CHARS) return voice;
  const head = graphemes.slice(0, VOICE_PREVIEW_CHARS).join("");
  // Drop a word the cut lands in, unless it is the only one.
  const preview = (
    /\s/.test(graphemes[VOICE_PREVIEW_CHARS] ?? "")
      ? head
      : head.replace(/\s+\S*$/, "")
  ).replace(/[\s,;:.]+$/, "");

  return (
    <details className="group">
      <summary className="focus-visible:outline-ring cursor-pointer list-none rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">{preview}… </span>
        <span className="font-medium underline underline-offset-4">
          <span className="group-open:hidden">{t("Brand.voiceShowAll")}</span>
          <span className="hidden group-open:inline">
            {t("Brand.voiceShowLess")}
          </span>
        </span>
      </summary>
      <p className="mt-1">{voice}</p>
    </details>
  );
}

export function CreateOrganizationWizard(props: CreateOrganizationWizardProps) {
  const [wasOpen, setWasOpen] = useState(props.open);
  const [sessionKey, setSessionKey] = useState(0);
  // Reset to a clean slate whenever the wizard is (re)opened.
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) {
      setSessionKey((count) => count + 1);
    }
  }
  return <CreateOrganizationWizardContent key={sessionKey} {...props} />;
}

function CreateOrganizationWizardContent({
  open,
  onOpenChange,
  onOrganizationReady,
}: CreateOrganizationWizardProps) {
  const t = useTranslations(
    "Components.Organizations.CreateOrganizationWizard",
  );
  const tDesignMd = useTranslations(DESIGN_MD_TRANSLATION_NAMESPACE);
  const router = useRouter();
  const { handleSelectWorkspace, whenSettled } = useWorkspaceSwitcher();

  const [step, setStep] = useState(0);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [organizationName, setOrganizationName] = useState("");
  const [normalizedUrl, setNormalizedUrl] = useState<string | null>(null);
  const [isCreatingOrg, setIsCreatingOrg] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);

  const [logoUrl, setLogoUrl] = useState("");
  const logoUrlRef = useLatestRef(logoUrl);
  const [isResolvingLogo, setIsResolvingLogo] = useState(false);
  const [pendingLogoFiles, setPendingLogoFiles] = useState<File[]>([]);
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);

  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [isCreatingLink, setIsCreatingLink] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimeout = useScheduledTimeout();
  const [emails, setEmails] = useState("");
  const [isSendingInvites, setIsSendingInvites] = useState(false);
  /** Error id prefix for the details step (messages live outside FormField). */
  const detailsErrorId = useId();
  const inviteFieldsId = useId();
  const logoDropzoneTitleId = useId();
  const logoHintId = useId();

  const logoStartedRef = useRef(false);
  const logoRequestIdRef = useRef(0);
  const brandStartedRef = useRef(false);
  const linkStartedRef = useRef(false);
  /** The first logo replaces the drop target, so focus moves to "Replace". */
  const focusReplaceLogoRef = useRef(false);
  /** Step whose heading last took focus. The opening step keeps Name focused. */
  const focusedStepRef = useRef(0);
  // Each step's buttons unmount with it, so focus fell back to the dialog and
  // a screen reader heard only "2 / 4". Start the new step at its title.
  const focusStepHeading = useCallback(
    (node: HTMLHeadingElement | null) => {
      if (!node || focusedStepRef.current === step) return;
      focusedStepRef.current = step;
      node.focus();
    },
    [step],
  );
  const orgCreateInFlightRef = useRef(false);
  // Lock callbacks synchronously, before React renders the pending state.
  const leavingRef = useRef(false);
  /** Last values actually persisted, so a step-back edit can be detected. */
  const savedValuesRef = useRef<{ name: string; url: string } | null>(null);
  /**
   * Set when the website changed after a guide was already generated. Without
   * `force`, the service short-circuits and returns the guide built from the
   * previous URL.
   */
  const brandForceRef = useRef(false);

  const detailsSchema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(2, { message: t("Details.nameInvalid") })
          .max(50, { message: t("Details.nameInvalid") }),
        url: z
          .string()
          .trim()
          .refine((value) => normalizeWebsiteUrl(value) !== null, {
            message: t("Details.urlInvalid"),
          }),
      }),
    [t],
  );

  const form = useForm<DetailsFormValues>({
    resolver: zodResolver(detailsSchema),
    defaultValues: { name: "", url: "" },
  });

  const designMdOwner = useMemo<DesignMdOwner>(
    () => ({ type: "organization", organizationId: organizationId ?? "" }),
    [organizationId],
  );

  const [brandResult, setBrandResult] = useState<PersistedDesignMd | null>(
    null,
  );
  const brand = useDesignMdGeneration({
    onCompleted: setBrandResult,
    messages: {
      generationFailed: tDesignMd("generateError"),
      saveFailed: tDesignMd("saveError"),
      startFailed: tDesignMd("startGenerateError"),
    },
    owner: designMdOwner,
  });

  const persistLogo = useCallback(
    async (
      nextLogo: string | null,
      previousLogo?: string,
    ): Promise<boolean> => {
      if (!organizationId) return false;
      const result = await authClient.organization.update({
        organizationId,
        data: { logo: nextLogo },
      });
      if (result?.error) {
        toast.error(result.error.message ?? t("Logo.uploadError"));
        return false;
      }
      if (previousLogo && previousLogo !== nextLogo) {
        void cleanupOwnedLogoBestEffort(
          "organization",
          organizationId,
          previousLogo,
        );
      }
      return true;
    },
    [organizationId, t],
  );

  const resolveLogoFromWebsite = useCallback(
    async (orgId: string, url: string) => {
      const requestId = ++logoRequestIdRef.current;
      setIsResolvingLogo(true);
      try {
        const result = await resolveOrganizationSiteIcon({
          url,
          organizationId: orgId,
        });
        if (logoRequestIdRef.current !== requestId) return;
        if (result.ok && result.value.url) {
          const previousLogo = logoUrlRef.current;
          const updateResult = await authClient.organization.update({
            organizationId: orgId,
            data: { logo: result.value.url },
          });
          if (logoRequestIdRef.current !== requestId) return;
          if (updateResult?.error) {
            console.error(
              "Failed to persist resolved organization logo",
              updateResult.error,
            );
            return;
          }
          setLogoUrl(result.value.url);
          if (previousLogo && previousLogo !== result.value.url) {
            void cleanupOwnedLogoBestEffort(
              "organization",
              orgId,
              previousLogo,
            );
          }
        }
      } catch (error) {
        if (logoRequestIdRef.current !== requestId) return;
        console.error("Failed to resolve organization logo", error);
      } finally {
        if (logoRequestIdRef.current === requestId) {
          setIsResolvingLogo(false);
        }
      }
    },
    [logoUrlRef],
  );

  /**
   * Shown in the dialog under the fields, not as a toast: a toast was gone
   * before anyone looked, and the dialog sat there unchanged. The next
   * Continue clears it (react-hook-form drops `root` errors on submit).
   */
  const showCreateError = useCallback(
    (message?: string | null) => {
      form.setError("root", { message: message ?? t("Errors.createFailed") });
    },
    [form, t],
  );

  /**
   * Creates the organization on first continue, and on later passes applies
   * any edits made after stepping back. A changed website invalidates both
   * derived artifacts, so the logo and brand guidelines are re-derived from
   * the new site rather than silently keeping the first one.
   */
  const handleCreateOrganization = useCallback(async (): Promise<{
    id: string;
    url: string;
  } | null> => {
    if (orgCreateInFlightRef.current) return null;

    const values = form.getValues();
    const url = normalizeWebsiteUrl(values.url);
    if (!url) return null;

    if (organizationId) {
      const saved = savedValuesRef.current;
      const nameChanged = saved?.name !== values.name;
      const urlChanged = saved?.url !== url;
      if (!nameChanged && !urlChanged) return { id: organizationId, url };

      orgCreateInFlightRef.current = true;
      setIsCreatingOrg(true);
      try {
        const result = await authClient.organization.update({
          organizationId,
          data: {
            name: values.name,
            // Only rewrite metadata when the website itself changed. The
            // DESIGN.md pointer it drops described the previous site, and
            // step 3 regenerates it for the new one.
            ...(urlChanged
              ? {
                  metadata:
                    buildOrganizationMetadataWithUrl(null, url) ?? undefined,
                }
              : {}),
          },
        });

        if (result.error) {
          showCreateError(result.error.message);
          return null;
        }

        savedValuesRef.current = { name: values.name, url };
        setOrganizationName(values.name);

        if (urlChanged) {
          logoRequestIdRef.current += 1;
          setIsResolvingLogo(false);
          setNormalizedUrl(url);
          setLogoUrl("");
          setPendingLogoFiles([]);
          logoStartedRef.current = false;
          brandStartedRef.current = false;
          brandForceRef.current = true;
          brand.reset();
          setBrandResult(null);
        }

        return { id: organizationId, url };
      } catch (error) {
        console.error("Failed to update organization", error);
        showCreateError();
        return null;
      } finally {
        orgCreateInFlightRef.current = false;
        setIsCreatingOrg(false);
      }
    }

    orgCreateInFlightRef.current = true;
    setIsCreatingOrg(true);
    try {
      // Core's workspaces resource (ADR 0051) generates the slug, stores the
      // website and makes the organization preferred.
      const created = await createOrganizationWorkspaceAction({
        name: values.name,
        websiteUrl: url,
      });

      if (!created.ok) {
        if (created.error.code === CommonErrorCode.UNAUTHENTICATED) {
          toast.error(created.error.message ?? t("Errors.createFailed"), {
            action: {
              label: t("Errors.unauthorizedAction"),
              onClick: () => router.push("/signin"),
            },
          });
        } else {
          showCreateError(created.error.message);
        }
        return null;
      }

      const { organizationId: createdId } = created.value;
      setOrganizationId(createdId);
      setOrganizationName(values.name);
      setNormalizedUrl(url);
      savedValuesRef.current = { name: values.name, url };
      return { id: createdId, url };
    } catch (error) {
      console.error("Failed to create organization", error);
      showCreateError();
      return null;
    } finally {
      orgCreateInFlightRef.current = false;
      setIsCreatingOrg(false);
    }
  }, [brand, form, organizationId, router, showCreateError, t]);

  const handleDetailsContinue = form.handleSubmit(async () => {
    const org = await handleCreateOrganization();
    if (!org) return;
    setStep(1);
    // Step 1 — resolve the favicon once we have an org + website.
    if (!logoStartedRef.current) {
      logoStartedRef.current = true;
      void resolveLogoFromWebsite(org.id, org.url);
    }
  });

  // Step 3 — mint the shareable invite link once (retry via button on failure).
  const mintInviteLink = useCallback(async () => {
    if (!organizationId || leavingRef.current) return;
    setIsCreatingLink(true);
    setLinkFailed(false);
    try {
      const result = await createOrganizationInviteLink({
        organizationId,
      });
      if (result.ok) {
        setInviteLink(result.value.url);
      } else {
        setLinkFailed(true);
        toast.error(t("Invite.linkError"));
      }
    } catch (error) {
      console.error("Failed to create invite link", error);
      setLinkFailed(true);
      toast.error(t("Invite.linkError"));
    } finally {
      setIsCreatingLink(false);
    }
  }, [organizationId, t]);

  function handleLogoContinue() {
    setStep(2);
    // Step 2 — generate the brand guidelines once.
    if (organizationId && normalizedUrl && !brandStartedRef.current) {
      brandStartedRef.current = true;
      const force = brandForceRef.current;
      brandForceRef.current = false;
      void brand.generate({ force, url: normalizedUrl });
    }
  }

  function handleBrandContinue() {
    setStep(SUCCESS_STEP);
    if (organizationId && !leavingRef.current && !linkStartedRef.current) {
      linkStartedRef.current = true;
      void mintInviteLink();
    }
  }

  const handleLogoUpload = useCallback(
    async (files: File[]) => {
      const logoFile = files[0];
      if (!logoFile || !organizationId) return;
      logoRequestIdRef.current += 1;
      setIsResolvingLogo(false);
      setIsUploadingLogo(true);
      const previousLogo = logoUrl;
      try {
        const uploaded = await raceWithTimeout(
          uploadOwnedLogoDirect({
            kind: "organization",
            ownerId: organizationId,
            file: logoFile,
            options: {
              allowedContentTypes: [...ORGANIZATION_LOGO_ALLOWED_MIME_TYPES],
              maxSizeBytes: ORGANIZATION_LOGO_MAX_SIZE_BYTES,
            },
          }),
          ORGANIZATION_LOGO_UPLOAD_CLIENT_TIMEOUT_MS,
        );
        const persisted = await persistLogo(uploaded.publicUrl, previousLogo);
        if (persisted) {
          focusReplaceLogoRef.current = !previousLogo;
          setLogoUrl(uploaded.publicUrl);
        }
      } catch (error) {
        toast.error(
          error instanceof ClientTimeoutError
            ? t("Logo.uploadError")
            : getUserFileUploadErrorMessage(error, t("Logo.uploadError")),
        );
      } finally {
        setPendingLogoFiles([]);
        setIsUploadingLogo(false);
      }
    },
    [logoUrl, organizationId, persistLogo, t],
  );

  const handleRemoveLogo = useCallback(() => {
    const requestId = logoRequestIdRef.current + 1;
    logoRequestIdRef.current = requestId;
    setIsResolvingLogo(false);
    const previousLogo = logoUrl;
    setLogoUrl("");
    setPendingLogoFiles([]);
    void persistLogo(null, previousLogo)
      .then((persisted) => {
        if (!persisted && logoRequestIdRef.current === requestId) {
          setLogoUrl(previousLogo);
        }
      })
      .catch((error: unknown) => {
        console.error("Failed to remove organization logo", error);
        if (logoRequestIdRef.current === requestId) {
          setLogoUrl(previousLogo);
        }
        toast.error(t("Logo.uploadError"));
      });
  }, [logoUrl, persistLogo, t]);

  const handleCopyLink = useCallback(async () => {
    if (!inviteLink || leavingRef.current) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      copiedTimeout.schedule(() => setCopied(false), COPIED_RESET_MS);
    } catch {
      toast.error(t("Invite.linkError"));
    }
  }, [copiedTimeout, inviteLink, t]);

  const handleSendInvites = useCallback(async () => {
    if (!organizationId || !emails.trim() || leavingRef.current) return;
    setIsSendingInvites(true);
    try {
      const result = await inviteOrganizationMembersBulk({
        organizationId,
        rawEmails: emails,
      });
      if (!result.ok) {
        toast.error(result.error.message ?? t("Invite.emailError"));
        return;
      }
      const sent = result.value.results.filter(
        (row) => row.status === "sent",
      ).length;
      const failed = result.value.results.length - sent;
      toast.success(t("Invite.inviteSummary", { sent, failed }));
      setEmails("");
    } catch (error) {
      console.error("Failed to send invites", error);
      toast.error(t("Invite.emailError"));
    } finally {
      setIsSendingInvites(false);
    }
  }, [organizationId, emails, t]);

  /** Returns whether the wizard may close now. */
  const completeOrganization = useCallback(
    (orgId: string): boolean => {
      if (onOrganizationReady) {
        leavingRef.current = true;
        setIsLeaving(true);
        setStep(SUCCESS_STEP);
        onOrganizationReady(orgId);
        return false;
      }
      // The dialog stays up until the sweep covers the screen, so the old
      // workspace never shows between it and the new one.
      leavingRef.current = true;
      setIsLeaving(true);
      void sweepWorkspace(async () => {
        onOpenChange(false);
        const settled = whenSettled();
        await handleSelectWorkspace(orgId, {
          shouldRedirectAgentJobsBasePath: false,
        });
        await settled;
      });
      return false;
    },
    [handleSelectWorkspace, onOpenChange, onOrganizationReady, whenSettled],
  );

  const isBusy = isCreatingOrg || isUploadingLogo || isLeaving;
  const brandDomain = normalizedUrl ? getDomainLabel(normalizedUrl) : "";

  const handleRequestClose = (nextOpen: boolean) => {
    if (isBusy || orgCreateInFlightRef.current || leavingRef.current) return;
    if (!nextOpen && organizationId && !completeOrganization(organizationId)) {
      return;
    }
    onOpenChange(nextOpen);
  };

  const logoLabels = {
    fileTooLarge: t("Logo.uploadError"),
    fileTypeNotAccepted: t("Logo.uploadError"),
    maxFilesExceeded: t("Logo.uploadError"),
    previewAlt: t("Logo.previewAlt"),
    remove: t("Logo.remove"),
    replace: t("Logo.replace"),
    upload: t("Logo.replace"),
    uploadError: t("Logo.uploadError"),
  };

  return (
    <Dialog open={open} onOpenChange={handleRequestClose}>
      <DialogContent className="bg-background top-0 left-0 grid h-dvh max-h-none w-full max-w-none! translate-x-0 translate-y-0 grid-rows-[auto_1fr_auto] gap-0 overflow-hidden rounded-none border-0 p-0 sm:top-[50%] sm:left-[50%] sm:h-[640px] sm:max-h-[92dvh] sm:w-[calc(100vw-4rem)] sm:max-w-2xl! sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-2xl sm:border [&>button]:top-5 [&>button]:right-5 sm:[&>button]:top-6 sm:[&>button]:right-6">
        <DialogTitle className="sr-only">{t("title")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("description")}
        </DialogDescription>

        {/* Keeps the close button's row; the step is only announced. */}
        <div className="h-14 sm:h-16">
          <span className="sr-only" aria-live="polite">
            {step + 1} / {TOTAL_STEPS}
          </span>
        </div>

        {/* Stage — one focal object per step, fixed height so nothing jumps */}
        {/* `m-auto` on the child, not `justify-center` on the scroller: a
            centered flex child that outgrows its container gets clipped at the
            top with no way to scroll back up. */}
        <div className="app-scrollbar flex min-h-0 flex-col items-center overflow-y-auto px-6 py-6 text-center sm:px-16">
          <div
            key={step}
            className="animate-in fade-in-0 slide-in-from-bottom-1 my-auto w-full duration-200 ease-out motion-reduce:animate-none"
          >
            {step === 0 && (
              <Form {...form}>
                <form id="create-org-details" onSubmit={handleDetailsContinue}>
                  <div className="flex min-h-24 flex-none items-center justify-center">
                    <OrgInitialTile control={form.control} />
                  </div>
                  <h2
                    ref={focusStepHeading}
                    tabIndex={-1}
                    className="outline-none mt-8 text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-3xl"
                  >
                    {t("Details.title")}
                  </h2>
                  <p className="text-muted-foreground mx-auto mt-3 max-w-[46ch] text-base leading-[1.6] text-balance">
                    {t("Details.subtitle")}
                  </p>

                  <div className="mx-auto mt-10 w-full max-w-md">
                    <div className="bg-card has-[:focus-visible]:ring-ring divide-y overflow-hidden rounded-xl border text-left has-[:focus-visible]:ring-2">
                      <FormField
                        control={form.control}
                        name="name"
                        render={({ field }) => (
                          <FormItem className="focus-within:bg-card-background grid grid-cols-[88px_1fr] items-center gap-3 space-y-0 px-4 transition-colors">
                            <FormLabel className="text-muted-foreground text-sm font-normal">
                              {t("Details.nameLabel")}
                            </FormLabel>
                            <FormControl
                              aria-describedby={
                                form.formState.errors.name
                                  ? `${detailsErrorId}-name`
                                  : undefined
                              }
                            >
                              <Input
                                autoFocus
                                placeholder={t("Details.namePlaceholder")}
                                className="placeholder:text-muted-foreground h-14 dark:bg-transparent border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
                                {...field}
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="url"
                        render={({ field }) => (
                          <FormItem className="focus-within:bg-card-background grid grid-cols-[88px_1fr] items-center gap-3 space-y-0 px-4 transition-colors">
                            <FormLabel className="text-muted-foreground text-sm font-normal">
                              {t("Details.urlLabel")}
                            </FormLabel>
                            <FormControl
                              aria-describedby={
                                form.formState.errors.url
                                  ? `${detailsErrorId}-url`
                                  : undefined
                              }
                            >
                              <Input
                                inputMode="url"
                                placeholder={t("Details.urlPlaceholder")}
                                className="placeholder:text-muted-foreground h-14 dark:bg-transparent border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
                                {...field}
                              />
                            </FormControl>
                          </FormItem>
                        )}
                      />
                    </div>
                    {/* Reserved slot so the first message does not move the hint */}
                    <div className="mt-2 flex min-h-5 flex-col gap-1 text-left">
                      {/* Below the card, not <FormMessage> inside it, so the
                          card keeps its shape. Each field's error is its own
                          line, so both show at once and each field's
                          aria-describedby names only its own error. A failed
                          create (`root`) shares the slot, next to Continue.
                          FormControl aria-invalid still comes from field state. */}
                      {(["name", "url", "root"] as const).map((field) => {
                        const message = form.formState.errors[field]?.message;
                        return message ? (
                          <FormErrorText
                            key={field}
                            id={`${detailsErrorId}-${field}`}
                            role="alert"
                          >
                            {message}
                          </FormErrorText>
                        ) : null;
                      })}
                    </div>
                    <p className="text-muted-foreground text-left text-sm">
                      {t("Details.urlHint")}
                    </p>
                  </div>
                </form>
              </Form>
            )}

            {step === 1 && (
              <>
                {/* With no logo, the drop target below is the step's one
                    upload control; an empty tile would be a second one. */}
                {isResolvingLogo || logoUrl ? (
                  <div className="mb-8 flex min-h-24 flex-none items-center justify-center">
                    {isResolvingLogo ? (
                      <div className="bg-muted flex size-24 items-center justify-center rounded-lg border">
                        <Loader2 className="text-muted-foreground size-6 animate-spin motion-reduce:animate-pulse" />
                      </div>
                    ) : (
                      <OrganizationLogoUploadField
                        disabled={isUploadingLogo}
                        isUploading={isUploadingLogo}
                        labels={logoLabels}
                        logoValue={logoUrl}
                        onPendingLogoFilesChange={setPendingLogoFiles}
                        onRemove={handleRemoveLogo}
                        onUpload={handleLogoUpload}
                        pendingLogoFiles={pendingLogoFiles}
                      />
                    )}
                  </div>
                ) : null}
                <h2
                  ref={focusStepHeading}
                  tabIndex={-1}
                  className="outline-none text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-3xl"
                >
                  {t("Logo.title")}
                </h2>
                <p className="text-muted-foreground mx-auto mt-3 max-w-[46ch] text-base leading-[1.6] text-balance">
                  {isResolvingLogo
                    ? t("Logo.generating")
                    : logoUrl
                      ? brandDomain
                        ? t("Logo.found", { domain: brandDomain })
                        : t("Logo.foundNoDomain")
                      : t("Logo.notFound")}
                </p>

                {/* With no logo, one drop target that also opens the file
                    picker. With one, the hover overlay alone reads as
                    decoration, so replacing gets an explicit labelled
                    control. */}
                {!isResolvingLogo && !logoUrl && (
                  <FileUpload
                    value={pendingLogoFiles}
                    onValueChange={setPendingLogoFiles}
                    accept={ORGANIZATION_LOGO_ACCEPT}
                    maxFiles={1}
                    maxSize={ORGANIZATION_LOGO_MAX_SIZE_BYTES}
                    multiple={false}
                    disabled={isUploadingLogo}
                    onAccept={handleLogoUpload}
                    // FileUpload's reasons are English; one translated line covers
                    // size, type and count, as `logoLabels` does.
                    onFileReject={() => toast.error(t("Logo.uploadError"))}
                    className="mx-auto mt-8 w-full max-w-md"
                  >
                    <FileUploadDropzone
                      role="button"
                      aria-labelledby={logoDropzoneTitleId}
                      aria-describedby={logoHintId}
                      aria-busy={isUploadingLogo || undefined}
                      className="cursor-pointer gap-1 px-6 py-10"
                    >
                      {isUploadingLogo ? (
                        <Loader2 className="text-muted-foreground mb-2 size-5 animate-spin motion-reduce:animate-pulse" />
                      ) : (
                        <CloudUpload className="mb-2 size-5" />
                      )}
                      <span id={logoDropzoneTitleId} className="font-medium">
                        {t("Logo.dropzone")}
                      </span>
                      <span
                        id={logoHintId}
                        className="text-muted-foreground text-sm"
                      >
                        {t("Logo.uploadHint")}
                      </span>
                    </FileUploadDropzone>
                  </FileUpload>
                )}
                {!isResolvingLogo && logoUrl && (
                  <div className="mt-8 flex flex-col items-center gap-2">
                    <FileUpload
                      value={pendingLogoFiles}
                      onValueChange={setPendingLogoFiles}
                      accept={ORGANIZATION_LOGO_ACCEPT}
                      maxFiles={1}
                      maxSize={ORGANIZATION_LOGO_MAX_SIZE_BYTES}
                      multiple={false}
                      disabled={isUploadingLogo}
                      onAccept={handleLogoUpload}
                      // FileUpload's reasons are English; one translated line covers
                      // size, type and count, as `logoLabels` does.
                      onFileReject={() => toast.error(t("Logo.uploadError"))}
                    >
                      <FileUploadTrigger asChild disabled={isUploadingLogo}>
                        <Button
                          ref={(node) => {
                            if (node && focusReplaceLogoRef.current) {
                              focusReplaceLogoRef.current = false;
                              node.focus();
                            }
                          }}
                          type="button"
                          variant="outline"
                          size="lg"
                          className="h-11 px-6"
                          loading={isUploadingLogo}
                        >
                          <CloudUpload className="size-4" />
                          {t("Logo.replace")}
                        </Button>
                      </FileUploadTrigger>
                    </FileUpload>
                    <p className="text-muted-foreground text-sm">
                      {t("Logo.uploadHint")}
                    </p>
                  </div>
                )}
              </>
            )}

            {step === 2 && (
              <>
                <div className="flex min-h-24 flex-none items-center justify-center">
                  {brand.status === "completed" ? (
                    <div className="bg-muted border-border flex size-24 items-center justify-center rounded-lg border transition-colors duration-200">
                      <Check className="text-foreground animate-in fade-in-0 size-7 duration-200" />
                    </div>
                  ) : brand.status === "failed" ? (
                    <div className="bg-muted flex size-24 items-center justify-center rounded-lg border">
                      <ImageOff className="text-muted-foreground size-6" />
                    </div>
                  ) : (
                    <div className="bg-muted flex size-24 items-center justify-center rounded-lg border transition-colors duration-200">
                      <Loader2 className="text-foreground size-6 animate-spin motion-reduce:animate-pulse" />
                    </div>
                  )}
                </div>

                <h2
                  ref={focusStepHeading}
                  tabIndex={-1}
                  className="outline-none mt-8 text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-3xl"
                >
                  {t("Brand.title")}
                </h2>

                <p className="text-muted-foreground mx-auto mt-3 max-w-[46ch] text-base leading-[1.6] text-balance">
                  {brand.status === "completed"
                    ? brandDomain
                      ? t("Brand.generated", { domain: brandDomain })
                      : t("Brand.generatedNoDomain")
                    : brand.status === "failed"
                      ? t("Brand.failedTitle")
                      : brandDomain
                        ? t("Brand.generating", { domain: brandDomain })
                        : t("Brand.generatingNoDomain")}
                  {/* A popover, not a tooltip: a tap has to open it, or phones
                      never see what brand guidelines are. */}
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        aria-label={t("Brand.title")}
                        className="focus-visible:ring-ring hit-area ml-1.5 inline-flex size-5 translate-y-[3px] items-center justify-center rounded-md outline-none focus-visible:ring-2"
                      >
                        <Info className="text-muted-foreground hover:text-foreground size-3.5 transition-colors duration-200" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      aria-label={t("Brand.title")}
                      className="text-sm"
                    >
                      {t("Brand.tooltip")}
                    </PopoverContent>
                  </Popover>
                </p>

                {brand.status !== "completed" && (
                  <p className="text-muted-foreground mt-3 text-sm">
                    {brand.status === "failed"
                      ? t("Brand.failedSubtitle")
                      : t("Brand.skipHint")}
                  </p>
                )}

                {brand.status === "completed" && (
                  <div className="mt-8">
                    <BrandLookSummary look={brandResult?.look} />
                    <p className="text-muted-foreground mx-auto mt-4 max-w-[46ch] text-sm text-balance">
                      {t("Brand.editHint")}
                    </p>
                  </div>
                )}

                {brand.status === "failed" && (
                  <div className="mt-10">
                    <Button
                      variant="outline"
                      size="lg"
                      className="h-11 px-6"
                      onClick={() => {
                        if (normalizedUrl) {
                          void brand.generate({
                            force: true,
                            url: normalizedUrl,
                          });
                        }
                      }}
                    >
                      <RotateCw className="size-4" />
                      {t("Brand.retry")}
                    </Button>
                  </div>
                )}
              </>
            )}

            {step === SUCCESS_STEP && (
              <>
                {/* Tighter than the setup steps: this slide stacks the link
                    row AND the email box, and with a two-line title it must
                    still fit the stage without scrolling. */}
                <div className="flex min-h-14 flex-none items-center justify-center">
                  <div className="bg-muted border-border flex size-14 items-center justify-center rounded-lg border">
                    <Check className="text-foreground animate-in fade-in-0 size-6 duration-200" />
                  </div>
                </div>
                <h2
                  ref={focusStepHeading}
                  tabIndex={-1}
                  className="outline-none mt-4 text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-3xl"
                >
                  {organizationName
                    ? t("Invite.title", { organization: organizationName })
                    : t("Invite.titleFallback")}
                </h2>
                <p className="text-muted-foreground mx-auto mt-2 max-w-[46ch] text-base leading-[1.6] text-balance">
                  {t("Invite.subtitle")}
                </p>

                <div className="mx-auto mt-5 w-full max-w-md">
                  <Label htmlFor={`${inviteFieldsId}-link`} className="mb-2">
                    {t("Invite.linkLabel")}
                  </Label>
                  <div className="bg-card-background has-[:focus-visible]:ring-ring flex h-14 items-center gap-3 rounded-xl border pr-2 pl-4 has-[:focus-visible]:ring-2">
                    <Link2 className="text-muted-foreground size-4 shrink-0" />
                    <Input
                      id={`${inviteFieldsId}-link`}
                      name="inviteLink"
                      aria-describedby={`${inviteFieldsId}-link-hint`}
                      aria-busy={isCreatingLink}
                      readOnly
                      value={inviteLink ?? ""}
                      onFocus={(event) => event.currentTarget.select()}
                      className="text-muted-foreground h-auto min-w-0 flex-1 truncate dark:bg-transparent border-0 bg-transparent px-0 font-mono shadow-none focus-visible:ring-0"
                    />
                    {linkFailed && !inviteLink ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-auto h-9 shrink-0 transition-colors duration-200"
                        disabled={isCreatingLink || isLeaving}
                        onClick={() => void mintInviteLink()}
                        aria-label={t("Invite.regenerate")}
                      >
                        <RotateCw className="size-4" />
                        <span className="hidden sm:inline">
                          {t("Invite.regenerate")}
                        </span>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-auto h-9 shrink-0 transition-colors duration-200"
                        disabled={!inviteLink || isCreatingLink || isLeaving}
                        onClick={() => void handleCopyLink()}
                        aria-label={
                          copied ? t("Invite.copied") : t("Invite.copy")
                        }
                      >
                        {copied ? (
                          <Check className="check-pop text-foreground size-4" />
                        ) : (
                          <Copy className="size-4" />
                        )}
                        <span className="hidden sm:inline">
                          {copied ? t("Invite.copied") : t("Invite.copy")}
                        </span>
                      </Button>
                    )}
                  </div>
                  <p
                    id={`${inviteFieldsId}-link-hint`}
                    className="text-muted-foreground mt-2 text-left text-sm"
                  >
                    {t("Invite.linkHint")}
                  </p>

                  <div className="bg-border my-3 h-px w-full" />

                  <Label htmlFor={`${inviteFieldsId}-emails`} className="mb-2">
                    {t("Invite.emailsLabel")}
                  </Label>
                  <Textarea
                    id={`${inviteFieldsId}-emails`}
                    name="inviteEmails"
                    aria-describedby={`${inviteFieldsId}-emails-hint`}
                    rows={2}
                    disabled={isLeaving}
                    value={emails}
                    onChange={(event) => setEmails(event.target.value)}
                    placeholder={t("Invite.emailsPlaceholder")}
                    className="bg-card-background dark:bg-card-background min-h-14 resize-none rounded-xl border px-4 py-3 shadow-none"
                  />
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <p
                      id={`${inviteFieldsId}-emails-hint`}
                      className="text-muted-foreground text-left text-sm"
                    >
                      {t("Invite.emailsHint")}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 shrink-0"
                      disabled={!emails.trim() || isLeaving}
                      loading={isSendingInvites}
                      onClick={() => void handleSendInvites()}
                    >
                      {t("Invite.sendInvites")}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Footer — exactly one filled action on screen */}
        <div className="bg-background flex items-center justify-between gap-3 px-6 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-8 sm:py-6 sm:pb-6">
          {/* Back stops at the last setup step. Past it there is nothing left
              to configure, and the organization already exists — offering
              "Back" there would imply the creation can be undone. */}
          {step > 0 && step < SUCCESS_STEP ? (
            <Button
              variant="ghost"
              className="text-muted-foreground h-11 px-4"
              onClick={() => setStep((current) => current - 1)}
              disabled={isBusy}
            >
              <ArrowLeft className="size-4" />
              {t("Nav.back")}
            </Button>
          ) : step === 0 && !organizationId ? (
            <Button
              type="button"
              variant="ghost"
              className="text-muted-foreground h-11 px-4"
              onClick={() => handleRequestClose(false)}
              disabled={isBusy}
              data-testid="create-org-wizard-back"
            >
              <ArrowLeft className="size-4" />
              {t("Nav.back")}
            </Button>
          ) : step < SUCCESS_STEP ? (
            <div />
          ) : null}

          {step === 0 && (
            <Button
              type="submit"
              form="create-org-details"
              variant="primary"
              size="lg"
              className="h-11 px-6"
              disabled={isBusy}
              loading={isCreatingOrg}
            >
              {t("Nav.next")}
              {/* Keep the icon mounted. It is the only svg, so unmounting it
                  drops `has-[>svg]` and the lg padding jumps while loading. */}
              <ArrowRight className="size-4" />
            </Button>
          )}
          {/* Without a logo, moving on skips it, and the label says so. */}
          {step === 1 && (
            <Button
              variant="primary"
              size="lg"
              className="h-11 px-6"
              onClick={handleLogoContinue}
              disabled={isBusy}
            >
              {logoUrl ? t("Nav.next") : t("Nav.skipForNow")}
              {logoUrl ? <ArrowRight className="size-4" /> : null}
            </Button>
          )}
          {/* Last configurable step: the label says so, and drops the forward
              arrow so it doesn't read as just another "next". */}
          {step === 2 && (
            <Button
              variant="primary"
              size="lg"
              className="h-11 px-6"
              onClick={handleBrandContinue}
              disabled={isBusy}
            >
              {t("Nav.finishSetup")}
            </Button>
          )}
          {step === SUCCESS_STEP && (
            <Button
              variant="primary"
              size="lg"
              className="h-11 w-full px-6"
              onClick={() => handleRequestClose(false)}
              disabled={isBusy}
              loading={isLeaving}
            >
              {t("Nav.finish")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
