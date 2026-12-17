import { Inbox, ShieldCheck, TriangleAlert } from "lucide-react";
import {
  BrandedShell,
  type ShellProps as BrandedShellProps,
  type ShellBrand,
} from "./BrandedShell.tsx";
import { type MessageKey, t } from "./text.ts";
import { PrimaryButton, Skeleton, StateMessage } from "./ui.tsx";

export type { ViewContext } from "./BrandedShell.tsx";
export type ShellProps<T> = BrandedShellProps<T, MessageKey>;

/** Sokosumi's states, in Web's look and words. */
const SOKOSUMI: ShellBrand<MessageKey> = {
  metaKey: "sokosumi",
  loading: (shape) => <Skeleton shape={shape} label={t("shell.loading")} />,
  error: () => (
    <StateMessage
      icon={TriangleAlert}
      title={t("shell.error.title")}
      body={t("shell.error.body")}
    />
  ),
  empty: (text = { title: "shell.empty.title", body: "shell.empty.body" }) => (
    <StateMessage icon={Inbox} title={t(text.title)} body={t(text.body)} />
  ),
  // A step only a person takes (ADR 0077): no control here, a link to Sokosumi.
  approval: (open) => (
    <StateMessage
      icon={ShieldCheck}
      title={t("shell.approval.title")}
      body={t("shell.approval.body")}
      action={
        open && (
          <PrimaryButton onClick={open}>
            {t("shell.approval.open")}
          </PrimaryButton>
        )
      }
    />
  ),
};

/** The frame every Sokosumi view shares. */
export function Shell<T>(props: ShellProps<T>) {
  return <BrandedShell brand={SOKOSUMI} {...props} />;
}
