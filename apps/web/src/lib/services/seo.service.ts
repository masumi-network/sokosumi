import "server-only";

import type {
  AcknowledgeProjectSeoReviewRequest,
  AddProjectSeoPageRequest,
  CreateProjectSeoActionTaskRequest,
  CreateProjectSeoMonitorRequest,
  CreateProjectSeoScopeRequest,
  CreateSeoAuditRequest,
  GetProjectSeoWorkspaceData,
  ImportProjectSeoAuditRequest,
  ListSeoAuditsData,
  ReadSeoWebAnalyticsRequest,
  RecordProjectSeoPageChangeRequest,
  RequestProjectSeoAnalysisRequest,
  SaveProjectSeoBrandTermsRequest,
  SaveProjectSeoCompetitorRequest,
  SaveProjectSeoKeywordRequest,
  SeoConsoleExportInput,
  SeoSiteTrafficInput,
  SetProjectSeoActionDismissedRequest,
  SetProjectSeoReviewDismissedRequest,
  SyncProjectSeoStatisticsData,
  UpdateProjectSeoScopeRequest,
} from "@sokosumi/core-client";
import {
  acknowledgeProjectSeoReview,
  acknowledgeSeoAuditReview,
  addProjectSeoPage,
  addSeoAuditPage,
  createProjectSeoActionTask,
  createProjectSeoMonitor,
  createProjectSeoScope,
  createSeoAudit,
  createSeoAuditActionTask,
  createSeoAuditMonitor,
  createSeoAuditScope,
  getAuditConsoleExports,
  getAuditWebAnalytics,
  getProjectConsoleExports,
  getProjectSeoWorkspace,
  getProjectWebAnalytics,
  getSeoAuditWorkspace,
  getSeoAuditWorkspaceMapping,
  importAuditConsoleExport,
  importProjectConsoleExport,
  importProjectSeoAudit,
  importSeoAuditReport,
  listAuditWebAnalyticsSites,
  listProjectSeoStatisticsProperties,
  listProjectWebAnalyticsSites,
  listSeoAuditStatisticsProperties,
  listSeoAudits,
  type RequestSeoCrawlNext,
  readAuditSiteTraffic,
  readAuditWebAnalytics,
  readProjectSiteTraffic,
  readProjectWebAnalytics,
  recordProjectSeoPageChange,
  recordSeoAuditPageChange,
  requestProjectSeoAnalysis,
  requestProjectSeoCrawlContinuation,
  requestSeoAuditAnalysis,
  requestSeoAuditCrawlContinuation,
  saveProjectSeoBrandTerms,
  saveProjectSeoCompetitor,
  saveProjectSeoKeyword,
  saveSeoAuditBrandTerms,
  saveSeoAuditCompetitor,
  saveSeoAuditKeyword,
  setProjectSeoActionDismissed,
  setProjectSeoReviewDismissed,
  setSeoAuditActionDismissed,
  setSeoAuditArchived,
  setSeoAuditReviewDismissed,
  syncProjectSeoStatistics,
  syncSeoAuditStatistics,
  updateProjectSeoScope,
  updateSeoAuditScope,
} from "@sokosumi/core-client";
import { withUnauthorizedCoreRedirect } from "@/lib/auth/handle-unauthorized-core-error";
import { createCoreGeneratedClient } from "@/lib/clients/core.client";
import { executeCoreOperation } from "@/lib/clients/core.request";
import type { SeoKeyProvider } from "@/lib/seo/connection-provider";
import type { SeoOwner } from "@/lib/seo/owner";

export type SeoWorkspaceQuery = NonNullable<
  GetProjectSeoWorkspaceData["query"]
>;

export const seoServiceNoRedirect = {
  async savedWebAnalytics(owner: SeoOwner) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? getAuditWebAnalytics
          : getProjectWebAnalytics)({ client, path: { id: owner.id } }),
      "Failed to load web analytics",
    );
    return response.data;
  },
  async webAnalyticsSites(owner: SeoOwner, provider: SeoKeyProvider) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? listAuditWebAnalyticsSites
          : listProjectWebAnalyticsSites)({
          client,
          path: { id: owner.id, provider },
        }),
      "Failed to list web analytics sites",
    );
    return response.data;
  },
  async readWebAnalytics(
    owner: SeoOwner,
    provider: SeoKeyProvider,
    body: ReadSeoWebAnalyticsRequest,
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? readAuditWebAnalytics
          : readProjectWebAnalytics)({
          client,
          path: { id: owner.id, provider },
          body,
        }),
      "Failed to read web analytics",
    );
    return response.data;
  },
  async siteTraffic(owner: SeoOwner, body: SeoSiteTrafficInput) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? readAuditSiteTraffic
          : readProjectSiteTraffic)({ client, path: { id: owner.id }, body }),
      "Failed to read website traffic",
    );
    return response.data;
  },
  async consoleExports(
    owner: SeoOwner,
    taskId: string,
    body?: SeoConsoleExportInput,
  ) {
    const path = { id: owner.id, taskId };
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) => {
        if (body) {
          return (
            owner.kind === "audit"
              ? importAuditConsoleExport
              : importProjectConsoleExport
          )({ client, path, body });
        }
        return (
          owner.kind === "audit"
            ? getAuditConsoleExports
            : getProjectConsoleExports
        )({ client, path });
      },
      "Failed to access private Search Console exports",
    );
    return response.data;
  },
  async listAudits(query: NonNullable<ListSeoAuditsData["query"]> = {}) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) => listSeoAudits({ client, query }),
      "Failed to load SEO audits",
    );
    return { audits: response.data, pagination: response.meta.pagination };
  },
  async createAudit(body: CreateSeoAuditRequest) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) => createSeoAudit({ client, body }),
      "Failed to create SEO audit",
    );
    return response.data;
  },
  async setAuditArchived(auditId: string, archived: boolean) {
    await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        setSeoAuditArchived({
          client,
          path: { id: auditId },
          body: { archived },
        }),
      "Failed to update SEO report archive status",
    );
  },
  async getWorkspace(owner: SeoOwner, query: SeoWorkspaceQuery = {}) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? getSeoAuditWorkspace
          : getProjectSeoWorkspace)({ client, path: { id: owner.id }, query }),
      "Failed to load SEO workspace",
    );
    return response.data;
  },
  /** The workspace that holds an Audit, or null when this reader cannot open the Audit in any workspace. */
  async getAuditWorkspaceMapping(auditId: string) {
    try {
      const response = await executeCoreOperation(
        createCoreGeneratedClient,
        (client) =>
          getSeoAuditWorkspaceMapping({ client, path: { id: auditId } }),
        "Failed to find the workspace of the SEO audit",
      );
      return response.data;
    } catch {
      return null;
    }
  },
  async addPage(owner: SeoOwner, body: AddProjectSeoPageRequest) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit" ? addSeoAuditPage : addProjectSeoPage)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to add SEO page",
    );
    return response.data;
  },
  async createScope(owner: SeoOwner, body: CreateProjectSeoScopeRequest) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit" ? createSeoAuditScope : createProjectSeoScope)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to create SEO scope",
    );
    return response.data;
  },
  async updateScope(
    owner: SeoOwner,
    scopeId: string,
    body: UpdateProjectSeoScopeRequest,
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit" ? updateSeoAuditScope : updateProjectSeoScope)({
          client,
          path: { id: owner.id, scopeId },
          body,
        }),
      "Failed to update SEO scope",
    );
    return response.data;
  },
  async importAudit(owner: SeoOwner, body: ImportProjectSeoAuditRequest) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit" ? importSeoAuditReport : importProjectSeoAudit)(
          { client, path: { id: owner.id }, body },
        ),
      "Failed to import SEO audit",
    );
    return response.data;
  },
  async requestAnalysis(
    owner: SeoOwner,
    body: RequestProjectSeoAnalysisRequest,
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? requestSeoAuditAnalysis
          : requestProjectSeoAnalysis)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to request SEO analysis",
    );
    return response.data;
  },
  async continueCrawl(owner: SeoOwner, body: RequestSeoCrawlNext) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? requestSeoAuditCrawlContinuation
          : requestProjectSeoCrawlContinuation)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to request the next site crawl",
    );
    return response.data;
  },
  async saveKeyword(owner: SeoOwner, body: SaveProjectSeoKeywordRequest) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit" ? saveSeoAuditKeyword : saveProjectSeoKeyword)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to save SEO keyword",
    );
    return response.data;
  },
  async saveCompetitor(owner: SeoOwner, body: SaveProjectSeoCompetitorRequest) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? saveSeoAuditCompetitor
          : saveProjectSeoCompetitor)({ client, path: { id: owner.id }, body }),
      "Failed to save SEO competitor",
    );
    return response.data;
  },
  async acknowledgeReview(
    owner: SeoOwner,
    body: AcknowledgeProjectSeoReviewRequest,
  ) {
    return executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? acknowledgeSeoAuditReview
          : acknowledgeProjectSeoReview)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to mark the SEO recommendation as reviewed",
    );
  },
  async setActionDismissed(
    owner: SeoOwner,
    body: SetProjectSeoActionDismissedRequest,
  ) {
    return executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? setSeoAuditActionDismissed
          : setProjectSeoActionDismissed)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to update the SEO action dismissal",
    );
  },
  async setReviewDismissed(
    owner: SeoOwner,
    body: SetProjectSeoReviewDismissedRequest,
  ) {
    return executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? setSeoAuditReviewDismissed
          : setProjectSeoReviewDismissed)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to update the SEO review dismissal",
    );
  },
  async createActionTask(
    owner: SeoOwner,
    body: CreateProjectSeoActionTaskRequest,
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? createSeoAuditActionTask
          : createProjectSeoActionTask)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to create SEO action task",
    );
    return response.data;
  },
  async recordPageChange(
    owner: SeoOwner,
    body: RecordProjectSeoPageChangeRequest,
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? recordSeoAuditPageChange
          : recordProjectSeoPageChange)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to record page change",
    );
    return response.data;
  },
  async saveBrandTerms(owner: SeoOwner, body: SaveProjectSeoBrandTermsRequest) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? saveSeoAuditBrandTerms
          : saveProjectSeoBrandTerms)({
          client,
          path: { id: owner.id },
          body,
        }),
      "Failed to save brand terms",
    );
    return response.data;
  },
  async createMonitor(owner: SeoOwner, body: CreateProjectSeoMonitorRequest) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? createSeoAuditMonitor
          : createProjectSeoMonitor)({ client, path: { id: owner.id }, body }),
      "Failed to create SEO monitor",
    );
    return response.data;
  },
  async statisticsProperties(
    owner: SeoOwner,
    provider: "ga4" | "search_console",
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? listSeoAuditStatisticsProperties
          : listProjectSeoStatisticsProperties)({
          client,
          path: { id: owner.id },
          query: { provider },
        }),
      "Failed to load SEO statistics properties",
    );
    return response.data;
  },
  async syncStatistics(
    owner: SeoOwner,
    body: NonNullable<SyncProjectSeoStatisticsData["body"]>,
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        (owner.kind === "audit"
          ? syncSeoAuditStatistics
          : syncProjectSeoStatistics)({ client, path: { id: owner.id }, body }),
      "Failed to sync SEO statistics",
    );
    return response.data;
  },
};

export const seoService = withUnauthorizedCoreRedirect(seoServiceNoRedirect);
