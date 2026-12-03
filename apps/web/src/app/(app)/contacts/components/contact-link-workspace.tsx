"use client";

import { createContext, type ReactNode, useContext, useMemo } from "react";

interface ContactWorkspaces {
  active: string | undefined;
  available: readonly string[];
}

const ContactLinkWorkspace = createContext<ContactWorkspaces | null>(null);

export function useContactLinkWorkspaces() {
  return useContext(ContactLinkWorkspace);
}

export function useContactWorkspaceId() {
  return useContactLinkWorkspaces()?.active;
}

export function ContactLinkWorkspaceProvider({
  workspaceId,
  available,
  children,
}: {
  workspaceId: string | undefined;
  available?: readonly string[];
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({
      active: workspaceId,
      available: available ?? (workspaceId ? [workspaceId] : []),
    }),
    [workspaceId, available],
  );
  return <ContactLinkWorkspace value={value}>{children}</ContactLinkWorkspace>;
}
