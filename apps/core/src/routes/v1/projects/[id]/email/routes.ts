import type { OpenAPIHonoWithAuth } from "@/lib/hono";

import { mountEmailEventAndAnalyticsRoutes } from "./events.js";
import { mountEmailSequenceRoutes } from "./sequences.js";
import { mountEmailTemplateRoutes } from "./templates.js";

export default function mountProjectEmailAutomationRoutes(
  app: Pick<OpenAPIHonoWithAuth, "openapi">,
): void {
  mountEmailTemplateRoutes(app);
  mountEmailSequenceRoutes(app);
  mountEmailEventAndAnalyticsRoutes(app);
}
