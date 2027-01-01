import type { Connection } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { BotFace, botFaceSeed } from "@/components/soko-bot/bot-face";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

type BotRef = Connection["bots"][number];
type Account = Connection["accounts"][number];

export function BotAvatar({
  bot,
  className,
}: {
  bot: BotRef;
  className?: string;
}) {
  return (
    <BotFace
      imageUrl={bot.avatarImageUrl}
      seed={botFaceSeed({ id: bot.id, avatarSeed: bot.avatarSeed })}
      className={cn("shrink-0", className)}
    />
  );
}

/** Round faces, the first names and how many more. */
export function BotsLine({
  bots,
  all = false,
}: {
  bots: BotRef[];
  all?: boolean;
}) {
  const t = useTranslations("App.Connections.List");
  const shown = all ? bots : bots.slice(0, 2);
  const rest = bots.length - shown.length;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="flex shrink-0 -space-x-1.5">
        {shown.map((b) => (
          <BotAvatar
            key={b.id}
            bot={b}
            className="ring-background size-4 rounded-full ring-2"
          />
        ))}
      </span>
      <span className="truncate">
        {shown.map((b) => b.name ?? t("sokoBotFallback")).join(", ")}
        {rest > 0 ? ` +${rest}` : ""}
      </span>
    </span>
  );
}

export function AccountFace({
  account,
  className,
}: {
  account: Account;
  className?: string;
}) {
  return (
    <Avatar className={cn("shrink-0", className)}>
      {account.avatarUrl ? (
        <AvatarImage src={account.avatarUrl} alt="" />
      ) : null}
      <AvatarFallback className="bg-muted text-muted-foreground text-2xs">
        {(account.label ?? "?").replace(/^@/, "").slice(0, 1).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}
