import type { BlobFile } from "@sokosumi/core-client";
import type { InputSchemaType } from "@sokosumi/masumi/schemas";
import { resolveUserUploadContentType } from "@sokosumi/utils";
import {
  CoreApiRequestError,
  coreClient,
} from "@/lib/clients/core.browser.client";
import { formatBytes } from "@/lib/utils/format-bytes";

export type UserFileUploadErrorCode =
  | "invalid"
  | "too_large"
  | "unauthorized"
  | "unsupported_type"
  | "aborted"
  | "network"
  | "unknown";

export class UserFileUploadError extends Error {
  code: UserFileUploadErrorCode;

  constructor(code: UserFileUploadErrorCode, message: string) {
    super(message);
    this.name = "UserFileUploadError";
    this.code = code;
  }
}

export interface UserFileUploadProgress {
  loaded: number;
  total: number;
  percentage: number;
}

export interface UploadUserFileDirectOptions {
  abortSignal?: AbortSignal;
  onUploadProgress?: (progress: UserFileUploadProgress) => void;
  allowedContentTypes?: readonly string[];
  maxSizeBytes?: number;
}

function extractMaxSizeFromMessage(message: string): number | null {
  const matches = message.match(/\b\d{4,}\b/g);
  if (!matches) {
    return null;
  }

  const maxSize = matches.map(Number).find((value) => value > 1024);
  return maxSize ?? null;
}

function toUserFileUploadError(error: unknown): UserFileUploadError {
  if (error instanceof UserFileUploadError) {
    return error;
  }

  if (error instanceof CoreApiRequestError) {
    const normalizedMessage = error.message.toLowerCase();

    if (error.status === 401 || error.status === 403) {
      return new UserFileUploadError(
        "unauthorized",
        "You need to log in before uploading files.",
      );
    }

    if (error.status === 400 || error.status === 413 || error.status === 422) {
      if (
        normalizedMessage.includes("content type") ||
        normalizedMessage.includes("allowedcontenttypes") ||
        normalizedMessage.includes("unsupported content types")
      ) {
        return new UserFileUploadError(
          "unsupported_type",
          "File type is not accepted.",
        );
      }

      const maxSize = extractMaxSizeFromMessage(error.message);
      if (maxSize !== null) {
        return new UserFileUploadError(
          "too_large",
          `File is too large. Maximum size is ${formatBytes(maxSize)}.`,
        );
      }

      return new UserFileUploadError("too_large", error.message);
    }

    if (error.status === 503) {
      return new UserFileUploadError(
        "network",
        "Upload service is currently unavailable. Please try again.",
      );
    }

    return new UserFileUploadError("unknown", error.message);
  }

  if (!(error instanceof Error)) {
    return new UserFileUploadError("unknown", "Failed to upload file.");
  }

  if (error.name === "AbortError") {
    return new UserFileUploadError("aborted", "Upload canceled.");
  }

  if (error.name === "TimeoutError" || error.name === "TypeError") {
    return new UserFileUploadError(
      "network",
      "Network error while uploading file. Please try again.",
    );
  }

  return new UserFileUploadError("unknown", error.message);
}

export function getUserFileUploadErrorMessage(
  error: unknown,
  fallbackMessage: string = "Failed to upload file.",
): string {
  const typedError = toUserFileUploadError(error);

  return typedError.message || fallbackMessage;
}

interface BlobPutResponseBody {
  url?: string;
  pathname?: string;
  downloadUrl?: string;
  etag?: string;
}

function toBlobFileFromPut(
  file: File,
  blob: {
    url: string;
    pathname: string;
    downloadUrl: string;
    etag: string;
  },
): BlobFile {
  return {
    publicUrl: blob.url,
    metadata: {
      pathname: blob.pathname,
      downloadUrl: blob.downloadUrl,
      size: file.size,
      uploadedAt: new Date(),
      etag: blob.etag,
    },
  };
}

function parsePutResponseBody(raw: string): BlobPutResponseBody {
  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw) as BlobPutResponseBody;
  } catch {
    return {};
  }
}

/**
 * PUT raw bytes to a Blob presigned URL (same wire as task-file mint).
 * Uses XHR so `onUploadProgress` works without the Blob SDK.
 */
export async function uploadViaPresignedUrl(
  file: File,
  contentType: string,
  session: {
    uploadUrl: string;
    pathname: string;
    headers?: { "Content-Type"?: string };
  },
  options: UploadUserFileDirectOptions,
): Promise<BlobFile> {
  const headerContentType = session.headers?.["Content-Type"] ?? contentType;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", session.uploadUrl);
    xhr.setRequestHeader("Content-Type", headerContentType);
    // Blob reads the type from this header; without it, it guesses from the
    // extension (.m4a as audio/mp4) and refuses a grant for audio/m4a.
    xhr.setRequestHeader("x-content-type", headerContentType);
    xhr.responseType = "text";

    xhr.upload.onprogress = (event) => {
      if (!options.onUploadProgress || !event.lengthComputable) {
        return;
      }

      const total = event.total > 0 ? event.total : file.size;
      const loaded = event.loaded;
      options.onUploadProgress({
        loaded,
        total,
        percentage: total > 0 ? Math.round((loaded / total) * 100) : 0,
      });
    };

    const abort = () => {
      xhr.abort();
    };

    if (options.abortSignal) {
      if (options.abortSignal.aborted) {
        reject(new UserFileUploadError("aborted", "Upload canceled."));
        return;
      }
      options.abortSignal.addEventListener("abort", abort, { once: true });
    }

    xhr.onload = () => {
      options.abortSignal?.removeEventListener("abort", abort);

      if (xhr.status < 200 || xhr.status >= 300) {
        reject(
          new UserFileUploadError(
            "unknown",
            `Blob upload failed with status ${xhr.status}.`,
          ),
        );
        return;
      }

      const body = parsePutResponseBody(xhr.responseText);
      const url = body.url;
      if (!url) {
        reject(
          new UserFileUploadError(
            "unknown",
            "Blob upload succeeded but returned no public URL.",
          ),
        );
        return;
      }

      options.onUploadProgress?.({
        loaded: file.size,
        total: file.size,
        percentage: 100,
      });

      resolve(
        toBlobFileFromPut(file, {
          url,
          pathname: body.pathname ?? session.pathname,
          downloadUrl: body.downloadUrl ?? url,
          etag: body.etag ?? xhr.getResponseHeader("etag") ?? "",
        }),
      );
    };

    xhr.onerror = () => {
      options.abortSignal?.removeEventListener("abort", abort);
      reject(
        new UserFileUploadError(
          "network",
          "Network error while uploading file. Please try again.",
        ),
      );
    };

    xhr.onabort = () => {
      options.abortSignal?.removeEventListener("abort", abort);
      reject(new UserFileUploadError("aborted", "Upload canceled."));
    };

    xhr.send(file);
  });
}

export async function uploadUserFileDirect(
  file: File,
  options: UploadUserFileDirectOptions = {},
): Promise<BlobFile> {
  if (!(file instanceof File) || file.size <= 0) {
    throw new UserFileUploadError("invalid", "File is required.");
  }

  const contentType = resolveUserUploadContentType(file.name, file.type);
  if (!contentType) {
    throw new UserFileUploadError(
      "unsupported_type",
      "File type could not be determined. Use a supported format or a file name with a known extension.",
    );
  }

  try {
    const sessionBody: {
      filename: string;
      contentType: string;
      size: number;
      allowedContentTypes?: string[];
      maxSizeBytes?: number;
    } = {
      filename: file.name,
      contentType,
      size: file.size,
    };
    if (options.allowedContentTypes) {
      sessionBody.allowedContentTypes = [...options.allowedContentTypes];
    }
    if (options.maxSizeBytes !== undefined) {
      sessionBody.maxSizeBytes = options.maxSizeBytes;
    }

    const uploadSession =
      await coreClient.createMyFileUploadSession(sessionBody);
    const session = uploadSession.data;

    if (!session.uploadUrl) {
      throw new UserFileUploadError(
        "unknown",
        "Upload session missing uploadUrl.",
      );
    }

    return await uploadViaPresignedUrl(
      file,
      contentType,
      {
        uploadUrl: session.uploadUrl,
        pathname: session.pathname,
        headers: session.headers,
      },
      options,
    );
  } catch (error) {
    throw toUserFileUploadError(error);
  }
}

export async function uploadInputDataFiles(
  inputData: InputSchemaType,
): Promise<void> {
  for (const [key, value] of Object.entries(inputData)) {
    if (value instanceof File) {
      const uploaded = await uploadUserFileDirect(value);
      inputData[key] = uploaded.publicUrl;
      continue;
    }

    if (!Array.isArray(value) || !value.every((item) => item instanceof File)) {
      continue;
    }

    const uploadedFiles = await Promise.all(
      value.map(async (file: File) => {
        const uploaded = await uploadUserFileDirect(file);
        return uploaded.publicUrl;
      }),
    );

    inputData[key] =
      uploadedFiles.length === 1 ? uploadedFiles[0] : uploadedFiles;
  }
}

export type OwnedLogoKind = "organization" | "vendor";

export interface UploadOwnedLogoDirectParams {
  kind: OwnedLogoKind;
  ownerId: string;
  file: File;
  options?: UploadUserFileDirectOptions;
  toError?: (error: unknown) => UserFileUploadError;
}

const OWNED_LOGO_KIND_LABEL: Record<OwnedLogoKind, string> = {
  organization: "Organization",
  vendor: "Vendor",
};

interface OwnedLogoSessionBody {
  filename: string;
  contentType: string;
  size: number;
  maxSizeBytes?: number;
}

async function mintOwnedLogoSession(
  kind: OwnedLogoKind,
  ownerId: string,
  sessionBody: OwnedLogoSessionBody,
) {
  switch (kind) {
    case "organization":
      return coreClient.createOrganizationLogoUploadSession(
        ownerId,
        sessionBody,
      );
    case "vendor":
      return coreClient.createVendorLogoUploadSession(ownerId, sessionBody);
    default: {
      const exhaustive: never = kind;
      throw new UserFileUploadError(
        "unknown",
        `Unhandled owned logo kind: ${exhaustive}`,
      );
    }
  }
}

async function deleteOwnedLogo(
  kind: OwnedLogoKind,
  ownerId: string,
  url: string,
) {
  switch (kind) {
    case "organization":
      return coreClient.cleanupOrganizationLogo(ownerId, { url });
    case "vendor":
      return coreClient.cleanupVendorLogo(ownerId, { url });
    default: {
      const exhaustive: never = kind;
      throw new UserFileUploadError(
        "unknown",
        `Unhandled owned logo kind: ${exhaustive}`,
      );
    }
  }
}

/**
 * Mint an owner-scoped logo upload session and PUT the file via the presigned URL.
 * Requires a non-empty ownerId — never mint under the user prefix.
 */
export async function uploadOwnedLogoDirect({
  kind,
  ownerId,
  file,
  options = {},
  toError = toUserFileUploadError,
}: UploadOwnedLogoDirectParams): Promise<BlobFile> {
  if (!ownerId.trim()) {
    throw new UserFileUploadError(
      "invalid",
      `${OWNED_LOGO_KIND_LABEL[kind]} id is required to upload a logo.`,
    );
  }

  if (!(file instanceof File) || file.size <= 0) {
    throw new UserFileUploadError("invalid", "File is required.");
  }

  const contentType = resolveUserUploadContentType(file.name, file.type);
  if (!contentType) {
    throw new UserFileUploadError(
      "unsupported_type",
      "File type could not be determined. Use a supported format or a file name with a known extension.",
    );
  }

  if (
    options.allowedContentTypes &&
    !options.allowedContentTypes.includes(contentType)
  ) {
    throw new UserFileUploadError(
      "unsupported_type",
      "File type is not accepted.",
    );
  }

  if (options.maxSizeBytes !== undefined && file.size > options.maxSizeBytes) {
    throw new UserFileUploadError(
      "too_large",
      `File is too large. Maximum size is ${formatBytes(options.maxSizeBytes)}.`,
    );
  }

  try {
    const sessionBody: OwnedLogoSessionBody = {
      filename: file.name,
      contentType,
      size: file.size,
    };
    if (options.maxSizeBytes !== undefined) {
      sessionBody.maxSizeBytes = options.maxSizeBytes;
    }

    const uploadSession = await mintOwnedLogoSession(
      kind,
      ownerId,
      sessionBody,
    );
    const session = uploadSession.data;

    if (!session.uploadUrl) {
      throw new UserFileUploadError(
        "unknown",
        "Upload session missing uploadUrl.",
      );
    }

    return await uploadViaPresignedUrl(
      file,
      contentType,
      {
        uploadUrl: session.uploadUrl,
        pathname: session.pathname,
        headers: session.headers,
      },
      options,
    );
  } catch (error) {
    throw toError(error);
  }
}

/**
 * Best-effort delete of a prior owner-scoped logo blob. Soft-fails on any error.
 */
export async function cleanupOwnedLogoBestEffort(
  kind: OwnedLogoKind,
  ownerId: string,
  previousLogoUrl: string | null | undefined,
): Promise<void> {
  const trimmedOwnerId = ownerId.trim();
  const trimmedUrl = previousLogoUrl?.trim();
  if (!trimmedOwnerId || !trimmedUrl) {
    return;
  }

  try {
    await deleteOwnedLogo(kind, trimmedOwnerId, trimmedUrl);
  } catch (error) {
    console.error(`Failed to cleanup previous ${kind} logo`, error);
  }
}
