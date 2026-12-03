import type { ReactNode } from "react";

import { AgentsTabs } from "@/components/agents/directory/agents-tabs.client";
import { OrganizationProductLayout } from "@/lib/auth/organization-product-layout";

export default function AgentsLayout({ children }: { children: ReactNode }) {
  return (
    <OrganizationProductLayout>
      <AgentsTabs />
      {children}
    </OrganizationProductLayout>
  );
}
