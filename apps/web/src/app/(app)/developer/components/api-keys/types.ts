import type { useTranslations } from "next-intl";

import type { ActionResultDto } from "@/lib/actions/action-result";
import type { ApiKeyIdentity } from "@/lib/actions/api-key/action";
import type { ActionError } from "@/lib/actions/errors/action-error";
import type { authClient } from "@/lib/auth/auth.client";

export type ApiKeyRecord = NonNullable<
  Awaited<ReturnType<typeof authClient.apiKey.list>>["data"]
>["apiKeys"][number];

export interface CreateApiKeyRequest {
  name: string;
}

export interface DeleteApiKeyFormData {
  keyId: string;
  confirmName: string;
}

export type CreateApiKeyResult = ActionResultDto<
  { key: string },
  { message: string }
>;

export interface UpdateApiKeyRequest {
  keyId: string;
  enabled: boolean;
}

export interface DeleteApiKeyRequest {
  keyId: string;
}

export interface UseApiKeysReturn {
  apiKeys: ApiKeyRecord[];
  isInitialLoading: boolean;
  error: string | null;
  refresh: (isInitial?: boolean) => Promise<void>;
  create: (data: CreateApiKeyRequest) => Promise<CreateApiKeyResult>;
  update: (data: UpdateApiKeyRequest) => Promise<boolean>;
  delete: (data: DeleteApiKeyRequest) => Promise<boolean>;
}

export interface DialogState {
  createDialog: {
    open: boolean;
    setOpen: (open: boolean) => void;
    createdKey: string | null;
    setCreatedKey: (key: string | null) => void;
  };
  deleteDialog: {
    open: boolean;
    setOpen: (open: boolean) => void;
    keyToDelete: ApiKeyRecord | null;
    setKeyToDelete: (key: ApiKeyRecord | null) => void;
  };
}

export interface ApiKeysHeaderProps {
  onCreateClick: () => void;
}

export interface ApiKeysListProps {
  apiKeys: ApiKeyRecord[];
  isInitialLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onToggleStatus: (apiKey: ApiKeyRecord) => Promise<void>;
  onDeleteClick: (apiKey: ApiKeyRecord) => void;
}

export interface CreateApiKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: (result: CreateApiKeyResult) => void;
  createApiKey: (data: CreateApiKeyRequest) => Promise<CreateApiKeyResult>;
  /** Personal keys only: Coworker keys cannot read `/users/me`. */
  testApiKey?: TestApiKey;
}

export interface DeleteApiKeyDialogProps {
  apiKey: ApiKeyRecord | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
  deleteApiKey: (data: DeleteApiKeyRequest) => Promise<boolean>;
}

export type TestApiKey = (request: {
  apiKey: string;
}) => Promise<ActionResultDto<ApiKeyIdentity, ActionError>>;

export interface ApiKeySuccessDisplayProps {
  apiKey: string;
  onClose: () => void;
  testApiKey?: TestApiKey;
}

export type TranslationFunction = ReturnType<typeof useTranslations>;
