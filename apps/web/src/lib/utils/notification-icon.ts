import type { NotificationItem } from "@sokosumi/core-client";
import { CHAT_MENTION_MESSAGE_KEY } from "@sokosumi/utils";
import {
  AtSign,
  Bell,
  CircleAlert,
  CircleCheck,
  CreditCard,
  type LucideIcon,
  Mail,
  MessageCircle,
  TriangleAlert,
} from "lucide-react";

const FAILURE_SUFFIXES = ["failed", "Failed", "outOfCredits", "canceled"];

/**
 * The icon a notification row leads with, so a list of rows reads by kind
 * before it reads by text: a mention, a message, a finished job, a failure.
 */
export function getNotificationIcon(
  notification: Pick<NotificationItem, "kind" | "messageKey">,
): LucideIcon {
  const { kind, messageKey } = notification;

  if (kind === "CHAT") {
    return messageKey === CHAT_MENTION_MESSAGE_KEY ? AtSign : MessageCircle;
  }

  if (kind === "BILLING") {
    return CreditCard;
  }

  if (kind === "MAILBOX") {
    return Mail;
  }

  if (kind === "JOB" || kind === "TASK" || kind === "PROJECT") {
    if (FAILURE_SUFFIXES.some((suffix) => messageKey.endsWith(suffix))) {
      return TriangleAlert;
    }
    if (messageKey.endsWith("Required") || messageKey.endsWith("overdue")) {
      return CircleAlert;
    }
    if (messageKey.endsWith("completed") || messageKey.endsWith("closed")) {
      return CircleCheck;
    }
  }

  return Bell;
}
