export * from "./renderers/index.js";
export {
  escapeHtmlText,
  extractTemplateVariables,
  type InterpolateTemplateTextOptions,
  interpolateNewsletterBlocks,
  interpolateTemplateText,
  isSafeTemplateUrl,
  resolveTemplateVariable,
  TEMPLATE_VARIABLE_PATTERN,
} from "./template-interpolation.js";
export type {
  BillingFollowUpReason,
  JobFailureNotificationEmailProps,
  TaskAttentionReason,
  TaskUpdateReason,
} from "./types.js";
