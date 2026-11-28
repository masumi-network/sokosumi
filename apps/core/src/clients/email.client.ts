import { createHash } from "node:crypto";
import { Resend } from "resend";

import { getEnv } from "@/config/env";
import { evalWorldWorkspace } from "@/lib/evals/eval-world-context";

let resendClient: Resend | null = null;

/**
 * Built on first use rather than at import. The notification helpers every
 * route loads import this module, and a client built at import would read
 * the key in every test that mocks the environment for something else.
 */
function resend(): Resend {
  if (!resendClient) {
    resendClient = new Resend(getEnv().RESEND_API_KEY);
  }
  return resendClient;
}

export const RESEND_BATCH_MAX_SIZE = 100;

/** An eval lane's member: `evals+lane<N>[-who]@…` (eval-lanes.service). */
const EVAL_LANE_ADDRESS = /^evals\+lane\d+(?:-[a-z0-9-]+)?@/i;

/**
 * An email of the eval world, never handed to Resend: one sent during an
 * eval lane's turn, or to any eval lane member, wherever it comes from (a
 * notification sent after the turn, a digest). Mixed recipients are not
 * sent either: a lane never mails a real person.
 */
function isEvalEmail(input: Pick<SendEmailInput, "to" | "bcc">): boolean {
  if (evalWorldWorkspace()) return true;
  return [input.to, input.bcc]
    .flat()
    .some((address) => !!address && EVAL_LANE_ADDRESS.test(address));
}

/** The id Resend would give, stable for the input; nothing is sent. */
function evalEmailId(input: SendEmailInput): { id: string } {
  const digest = createHash("sha1")
    .update(`${[input.to].flat().join(",")}\n${input.subject}\n${input.tag}`)
    .digest("hex")
    .slice(0, 16);
  return { id: `eval-email-${digest}` };
}

export function verifyEmailWebhook(
  options: Parameters<Resend["webhooks"]["verify"]>[0],
) {
  return resend().webhooks.verify(options);
}

export interface SendEmailInput {
  to: string | string[];
  subject: string;
  html: string;
  tag: string;
  from?: string;
  replyTo?: string;
  text?: string;
  headers?: Record<string, string>;
  bcc?: string | string[];
  /**
   * When Resend should send it, as an ISO instant. Absent means now.
   *
   * Resend holds a scheduled email for up to 30 days and gives it an id at
   * once, so the caller can cancel it by that id before it leaves.
   */
  scheduledAt?: string;
  /**
   * A key Resend keeps for a day, so a retried send of the same email is
   * answered with the first send's id rather than sent again.
   */
  idempotencyKey?: string;
}

function toResendPayload(input: SendEmailInput) {
  return {
    from: input.from ?? `Sokosumi <${getEnv().RESEND_FROM_EMAIL}>`,
    to: input.to,
    subject: input.subject,
    html: input.html,
    ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
    ...(input.text !== undefined ? { text: input.text } : {}),
    ...(input.headers !== undefined ? { headers: input.headers } : {}),
    ...(input.bcc !== undefined ? { bcc: input.bcc } : {}),
    ...(input.scheduledAt !== undefined
      ? { scheduledAt: input.scheduledAt }
      : {}),
    tags: [{ name: "category", value: input.tag }],
  };
}

function throwResendError(error: {
  message: string;
  name: string;
  statusCode: number | null;
}): never {
  throw Object.assign(new Error(error.message), {
    name: error.name,
    statusCode: error.statusCode,
    cause: error,
  });
}

export async function sendEmail(
  input: SendEmailInput,
): Promise<{ id: string }> {
  if (isEvalEmail(input)) return evalEmailId(input);
  const payload = toResendPayload(input);
  const { data, error } =
    input.idempotencyKey === undefined
      ? await resend().emails.send(payload)
      : await resend().emails.send(payload, {
          idempotencyKey: input.idempotencyKey,
        });

  if (error) {
    throwResendError(error);
  }

  if (!data?.id) {
    throw new Error("Resend email send returned no id");
  }

  return { id: data.id };
}

/**
 * Take back a scheduled email before Resend sends it.
 *
 * Throws when Resend refuses, which includes an email that has already left:
 * the caller decides what a refusal costs, and here it costs nothing but the
 * email the reader was going to get anyway.
 */
export async function cancelEmail(id: string): Promise<void> {
  // An eval email was never handed to Resend, so there is nothing to take back.
  if (id.startsWith("eval-email-")) return;
  const { error } = await resend().emails.cancel(id);

  if (error) {
    throwResendError(error);
  }
}

export async function sendEmails(
  inputs: SendEmailInput[],
): Promise<{ id: string }[]> {
  if (inputs.length === 0) {
    return [];
  }
  // Eval-world emails get stand-in ids in place; the rest go to Resend.
  const real = inputs.filter((input) => !isEvalEmail(input));
  if (real.length < inputs.length) {
    const sent = await sendEmails(real);
    let next = 0;
    return inputs.map((input) =>
      isEvalEmail(input) ? evalEmailId(input) : sent[next++]!,
    );
  }

  const ids: { id: string }[] = [];

  for (
    let offset = 0;
    offset < inputs.length;
    offset += RESEND_BATCH_MAX_SIZE
  ) {
    const chunk = inputs.slice(offset, offset + RESEND_BATCH_MAX_SIZE);
    const { data, error } = await resend().batch.send(
      chunk.map((input) => toResendPayload(input)),
    );

    if (error) {
      throwResendError(error);
    }

    const results = data?.data;
    if (!results || results.length !== chunk.length) {
      throw new Error("Resend batch send returned unexpected result length");
    }

    for (const item of results) {
      if (!item?.id) {
        throw new Error("Resend batch send returned no id");
      }
      ids.push({ id: item.id });
    }
  }

  return ids;
}

export type EmailDomain = NonNullable<
  Awaited<ReturnType<Resend["domains"]["get"]>>["data"]
>;

/** Registers a sending domain. Resend answers with the DNS records to publish. */
export async function createEmailDomain(name: string) {
  const { data, error } = await resend().domains.create({ name });
  if (error) throwResendError(error);
  if (!data) throw new Error("Resend domain create returned no domain");
  return data;
}

export async function getEmailDomain(id: string): Promise<EmailDomain> {
  const { data, error } = await resend().domains.get(id);
  if (error) throwResendError(error);
  if (!data) throw new Error("Resend domain get returned no domain");
  return data;
}

/** Asks Resend to look up the domain's DNS records again. */
export async function verifyEmailDomain(id: string): Promise<void> {
  const { error } = await resend().domains.verify(id);
  if (error) throwResendError(error);
}

export async function removeEmailDomain(id: string): Promise<void> {
  const { error } = await resend().domains.remove(id);
  if (error) throwResendError(error);
}
