import type { ReactNode } from "react";
import { SiX } from "react-icons/si";

import { GoogleIcon, MicrosoftIcon } from "@/components/social-icons";
import { AccountProvider } from "@/lib/auth/types";

/** The providers a viewer can link an account with, besides a password. */
export type SocialProvider = Exclude<
  AccountProvider,
  AccountProvider.CREDENTIAL
>;

export const SOCIAL_PROVIDERS: SocialProvider[] = [
  AccountProvider.GOOGLE,
  AccountProvider.MICROSOFT,
  AccountProvider.TWITTER,
];

/** Brand names, shown as written in every locale. */
export const SOCIAL_PROVIDER_NAMES: Record<SocialProvider, string> = {
  [AccountProvider.GOOGLE]: "Google",
  [AccountProvider.MICROSOFT]: "Microsoft",
  [AccountProvider.TWITTER]: "X",
};

export const SOCIAL_PROVIDER_ICONS: Record<SocialProvider, ReactNode> = {
  [AccountProvider.GOOGLE]: <GoogleIcon />,
  [AccountProvider.MICROSOFT]: <MicrosoftIcon />,
  [AccountProvider.TWITTER]: <SiX className="size-5" aria-hidden />,
};
