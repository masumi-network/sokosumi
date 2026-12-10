import type { EnvConfig } from "@/config/env";

import { parseAddress } from "@/lib/contacts/capture-provider";

export interface CusoEmailConfig {
  webhookSecret: string;
  /** The public address members write to, also Cuso's From. */
  fromAddress: string;
  /** This deployment's Resend receiving domain. */
  replyDomain: string;
  replySecret: string;
}

/**
 * The email channel's settings, or null while it is off. `CUSO_EMAIL_FROM`
 * is the launch switch: the other three are set ahead of it (SOKD-699).
 */
export function cusoEmailConfig(
  env: Pick<
    EnvConfig,
    | "RESEND_INBOUND_WEBHOOK_SECRET"
    | "CUSO_EMAIL_FROM"
    | "CUSO_EMAIL_REPLY_DOMAIN"
    | "CUSO_EMAIL_REPLY_SECRET"
  >,
): CusoEmailConfig | null {
  const {
    RESEND_INBOUND_WEBHOOK_SECRET: webhookSecret,
    CUSO_EMAIL_FROM: fromAddress,
    CUSO_EMAIL_REPLY_DOMAIN: replyDomain,
    CUSO_EMAIL_REPLY_SECRET: replySecret,
  } = env;
  if (!webhookSecret || !fromAddress || !replyDomain || !replySecret)
    return null;
  return {
    webhookSecret,
    fromAddress: fromAddress.toLowerCase(),
    replyDomain: replyDomain.toLowerCase(),
    replySecret,
  };
}

/**
 * Whether this deployment should read the mail. One Resend webhook sees all
 * of its team's inbound mail, previews' included, so the envelope recipient
 * decides, not the To header: the Google forward keeps `To: <public address>`
 * while Resend delivers to the reply domain. Which field carries the envelope
 * recipient (`received_for`) is checked live in SOKD-699.
 */
export function isForThisDeployment(
  recipients: { receivedFor: string[]; to: string[] },
  config: CusoEmailConfig,
): boolean {
  const onReplyDomain = (address: string) =>
    address.endsWith(`@${config.replyDomain}`);
  const addresses = (values: string[]) =>
    values.flatMap((value) => parseAddress(value, "invitation")?.email ?? []);
  if (recipients.receivedFor.length === 0)
    return addresses(recipients.to).some(onReplyDomain);
  return addresses(recipients.receivedFor).some(
    (address) => onReplyDomain(address) || address === config.fromAddress,
  );
}
