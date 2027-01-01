import { type SealedSecret, secretBox } from "@/lib/secret-box";

export type SealedSokoBotSecret = SealedSecret;

export const { seal: sealSokoBotSecret, open: openSokoBotSecret } =
  secretBox("soko-bot-secret-v1");
