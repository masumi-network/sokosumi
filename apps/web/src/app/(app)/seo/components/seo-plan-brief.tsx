"use client";

import {
  BarChart3,
  Link2,
  type LucideIcon,
  MousePointerClick,
  ScanSearch,
  TrendingUp,
  Users,
} from "lucide-react";
import type { SeoPlanMessageModel } from "./seo-plan-message-model";

type InsightSource = SeoPlanMessageModel["insights"][number]["source"];

export const SEO_INSIGHT_SOURCE_ICON: Record<InsightSource, LucideIcon> = {
  search_console: MousePointerClick,
  analytics: BarChart3,
  crawl: ScanSearch,
  keywords: TrendingUp,
  competitors: Users,
  backlinks: Link2,
};
