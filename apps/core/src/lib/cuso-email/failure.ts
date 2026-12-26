import { isPrismaDatabaseUnreachable } from "@/helpers/prisma";
import {
  getErrorName,
  getErrorStatusCode,
  isTransientFetchError,
  isTransientPrismaError,
} from "@/lib/external-service-errors";

/**
 * A step of handling an email failed in a way a later attempt can fix
 * (ADR 0094): the webhook answers 5xx and Resend retries it.
 */
export class CusoEmailRetryLater extends Error {
  override name = "CusoEmailRetryLater";
}

/**
 * How handling an email ended when it threw (ADR 0094): `retry` for the
 * temporary failures (Resend's 429, 5xx, timeouts and a running request with
 * the same idempotency key; Postgres or Redis not answering), `gone` when
 * Resend no longer has the email or thread, and `give_up` for anything else,
 * which a retry cannot fix.
 */
export function cusoEmailFailure(error: unknown): "retry" | "gone" | "give_up" {
  if (error instanceof CusoEmailRetryLater) return "retry";
  const status = getErrorStatusCode(error);
  if (status === 404) return "gone";
  if (
    status === 429 ||
    (typeof status === "number" && status >= 500) ||
    getErrorName(error) === "concurrent_idempotent_requests" ||
    isTransientFetchError(error) ||
    isTransientPrismaError(error) ||
    isPrismaDatabaseUnreachable(error)
  )
    return "retry";
  return "give_up";
}
