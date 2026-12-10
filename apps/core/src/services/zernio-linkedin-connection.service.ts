import { z } from "zod";
import { zernioRequest } from "@/clients/zernio.client";
import { conflict } from "@/helpers/error";
import { LINKEDIN_ORGANIZATION_URN_PREFIX } from "@/helpers/linkedin-person";
import {
  pickSocialAccount,
  type SocialAccountChoice,
  type SocialAccountPick,
} from "@/helpers/social-account-choice";

const option = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.string(),
  detail: z.string().nullish(),
});
const connection = z.object({
  platform: z.literal("linkedin"),
  profileId: z.string().min(1),
  status: z.string(),
  accountIds: z.array(z.string()),
  options: z.array(option).nullish(),
});
const connectedAccount = z.object({
  id: z.string().min(1),
  username: z.string().nullish(),
  displayName: z.string().nullish(),
  profilePicture: z.string().nullish(),
});

type LinkedInAccount = Omit<SocialAccountChoice, "id"> & {
  externalAccountId: string;
  optionId: string;
};

/** The sign-in's Pages first, then the person's own profile. */
function accountsOf(options: z.infer<typeof option>[]): LinkedInAccount[] {
  const pages = options.filter((entry) => entry.kind === "organization");
  const member = options.find((entry) => entry.kind === "member");
  return [
    ...pages.map((page) => ({
      externalAccountId: `${LINKEDIN_ORGANIZATION_URN_PREFIX}${page.id}`,
      optionId: page.id,
      name: page.name,
      handle: page.detail ?? null,
      kind: "page" as const,
    })),
    ...(member
      ? [
          {
            externalAccountId: member.id,
            optionId: member.id,
            name: member.name,
            handle: null,
            kind: "profile" as const,
          },
        ]
      : []),
  ];
}

function describe({
  name,
  handle,
  kind,
}: LinkedInAccount): Omit<SocialAccountChoice, "id"> {
  return { name, handle, kind };
}

export interface ZernioLinkedInSignIn {
  /** Our Zernio profile of this connection attempt. */
  profileId: string;
  /** Zernio's connection awaiting a pick, named on the sign-in's return address. */
  zernioConnectionId: string;
  /** The owner's pick, or Core's (the account a reconnect keeps). */
  pick: SocialAccountPick;
}

/**
 * Finishes a LinkedIn sign-in at Zernio as the picked Page or profile. Throws
 * `SocialAccountChoiceRequiredError` when the owner has to pick first.
 */
export async function connectZernioLinkedInAccount(
  input: ZernioLinkedInSignIn,
) {
  const path = `/connections/${encodeURIComponent(input.zernioConnectionId)}`;
  const pending = connection.parse(await zernioRequest(path));
  if (
    pending.profileId !== input.profileId ||
    pending.status !== "awaiting_selection"
  ) {
    throw conflict("LinkedIn sign-in does not belong to this connection");
  }
  const accounts = accountsOf(pending.options ?? []);
  const picked = Boolean(input.pick.choiceId || input.pick.externalAccountId);
  const account =
    pickSocialAccount(
      `zernio:${input.profileId}`,
      accounts,
      input.pick,
      describe,
    ) ??
    // No pick and no picker: the person's own profile, as before Pages.
    (picked ? null : (accounts.at(-1) ?? null));
  if (!account) throw conflict("That LinkedIn account is not in this sign-in");

  const completed = connection.parse(
    await zernioRequest(`${path}/complete`, {
      method: "POST",
      body: { optionIds: [account.optionId] },
    }),
  );
  const [accountId] = completed.accountIds;
  if (completed.status !== "connected" || !accountId)
    throw conflict("LinkedIn connection is not active");
  const result = connectedAccount.parse(
    await zernioRequest(`/accounts/${encodeURIComponent(accountId)}`),
  );
  return {
    connectedAccountId: `zernio:${result.id}`,
    identity: {
      id: account.externalAccountId,
      handle: result.username ?? account.handle,
      displayName: result.displayName ?? account.name,
      avatarUrl: result.profilePicture ?? null,
      subscriptionType: null,
    },
  };
}
