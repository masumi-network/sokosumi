import {
  createEmailEnrollmentRequestSchema,
  createEmailSequenceRequestSchema,
  createEmailTemplateRequestSchema,
  emailAutomationAnalyticsQuerySchema,
  emailAutomationAnalyticsSchema,
  emailEnrollmentSchema,
  emailSequenceDetailSchema,
  emailSequenceSchema,
  emailTemplateSchema,
  emitEmailEventRequestSchema,
  emitEmailEventResponseSchema,
  exitEmailEnrollmentRequestSchema,
  listEmailEnrollmentsQuerySchema,
  listEmailSequencesQuerySchema,
  listEmailTemplatesQuerySchema,
  patchEmailSequenceRequestSchema,
  patchEmailTemplateRequestSchema,
  previewEmailTemplateRequestSchema,
  previewEmailTemplateResponseSchema,
  setEmailSequenceStepsRequestSchema,
  testSendEmailTemplateRequestSchema,
  testSendEmailTemplateResponseSchema,
} from "@/schemas/email-automation.schema";
import { getEmailAutomationAnalytics } from "@/services/email-automations-send.service";
import { emitProjectEmailEvent } from "@/services/email-events.service";
import {
  activateEmailSequence,
  createEmailSequence,
  deleteEmailSequence,
  enrollSubscriberInSequence,
  exitEmailEnrollment,
  getEmailSequence,
  listEmailSequenceEnrollments,
  listEmailSequences,
  pauseEmailSequence,
  setEmailSequenceSteps,
  updateEmailSequence,
} from "@/services/email-sequences.service";
import {
  createEmailTemplate,
  deleteEmailTemplate,
  type EmailAutomationCreator,
  getEmailTemplate,
  listEmailTemplates,
  previewEmailTemplate,
  testSendEmailTemplate,
  updateEmailTemplate,
} from "@/services/email-templates.service";
import type { NewsletterScope } from "@/services/newsletter.service";

export type EmailAutomationToolName =
  | "list_email_templates"
  | "get_email_template"
  | "create_email_template"
  | "update_email_template"
  | "delete_email_template"
  | "preview_email_template"
  | "test_send_email_template"
  | "list_email_sequences"
  | "get_email_sequence"
  | "create_email_sequence"
  | "update_email_sequence"
  | "delete_email_sequence"
  | "set_email_sequence_steps"
  | "activate_email_sequence"
  | "pause_email_sequence"
  | "list_email_sequence_enrollments"
  | "enroll_email_subscriber"
  | "exit_email_enrollment"
  | "emit_email_event"
  | "get_email_automation_analytics";

/**
 * Runs an email automation tool for Soko Bot / Cuso in an already-authorized
 * project scope. Agents can create, update, and activate templates & sequences
 * directly while deliverability guardrails (bounce/unsubscribe blocks, warmup
 * caps, idempotency keys, and safe interpolation) are enforced in Core services.
 */
export async function runEmailAutomationTool(
  tool: EmailAutomationToolName,
  rawInput: Record<string, unknown>,
  scope: NewsletterScope,
  creator: EmailAutomationCreator = {},
): Promise<unknown> {
  switch (tool) {
    case "list_email_templates": {
      const result = await listEmailTemplates(
        scope,
        listEmailTemplatesQuerySchema.parse(rawInput),
      );
      return {
        templates: result.templates.map((item) =>
          emailTemplateSchema.parse(item),
        ),
        pagination: result.pagination,
      };
    }
    case "get_email_template": {
      const templateId = String(rawInput.templateId ?? "");
      return emailTemplateSchema.parse(
        await getEmailTemplate(scope, templateId),
      );
    }
    case "create_email_template": {
      return emailTemplateSchema.parse(
        await createEmailTemplate(
          scope,
          createEmailTemplateRequestSchema.parse(rawInput),
          creator,
        ),
      );
    }
    case "update_email_template": {
      const { templateId, ...patch } = rawInput;
      return emailTemplateSchema.parse(
        await updateEmailTemplate(
          scope,
          String(templateId ?? ""),
          patchEmailTemplateRequestSchema.parse(patch),
          creator.creatorUserId,
        ),
      );
    }
    case "delete_email_template": {
      const templateId = String(rawInput.templateId ?? "");
      await deleteEmailTemplate(scope, templateId);
      return { id: templateId, deleted: true };
    }
    case "preview_email_template": {
      return previewEmailTemplateResponseSchema.parse(
        await previewEmailTemplate(
          scope,
          previewEmailTemplateRequestSchema.parse(rawInput),
        ),
      );
    }
    case "test_send_email_template": {
      const { templateId, ...payload } = rawInput;
      return testSendEmailTemplateResponseSchema.parse(
        await testSendEmailTemplate(
          scope,
          String(templateId ?? ""),
          testSendEmailTemplateRequestSchema.parse(payload),
        ),
      );
    }
    case "list_email_sequences": {
      const result = await listEmailSequences(
        scope,
        listEmailSequencesQuerySchema.parse(rawInput),
      );
      return {
        sequences: result.sequences.map((item) =>
          emailSequenceSchema.parse(item),
        ),
        pagination: result.pagination,
      };
    }
    case "get_email_sequence": {
      return emailSequenceDetailSchema.parse(
        await getEmailSequence(scope, String(rawInput.sequenceId ?? "")),
      );
    }
    case "create_email_sequence": {
      return emailSequenceDetailSchema.parse(
        await createEmailSequence(
          scope,
          createEmailSequenceRequestSchema.parse(rawInput),
          creator,
        ),
      );
    }
    case "update_email_sequence": {
      const { sequenceId, ...patch } = rawInput;
      return emailSequenceDetailSchema.parse(
        await updateEmailSequence(
          scope,
          String(sequenceId ?? ""),
          patchEmailSequenceRequestSchema.parse(patch),
          creator.creatorUserId,
        ),
      );
    }
    case "delete_email_sequence": {
      const sequenceId = String(rawInput.sequenceId ?? "");
      await deleteEmailSequence(scope, sequenceId);
      return { id: sequenceId, deleted: true };
    }
    case "set_email_sequence_steps": {
      const { sequenceId, ...payload } = rawInput;
      return emailSequenceDetailSchema.parse(
        await setEmailSequenceSteps(
          scope,
          String(sequenceId ?? ""),
          setEmailSequenceStepsRequestSchema.parse(payload),
        ),
      );
    }
    case "activate_email_sequence": {
      return emailSequenceDetailSchema.parse(
        await activateEmailSequence(
          scope,
          String(rawInput.sequenceId ?? ""),
          creator.creatorUserId,
        ),
      );
    }
    case "pause_email_sequence": {
      return emailSequenceDetailSchema.parse(
        await pauseEmailSequence(scope, String(rawInput.sequenceId ?? "")),
      );
    }
    case "list_email_sequence_enrollments": {
      const { sequenceId, ...query } = rawInput;
      const result = await listEmailSequenceEnrollments(
        scope,
        String(sequenceId ?? ""),
        listEmailEnrollmentsQuerySchema.parse(query),
      );
      return {
        enrollments: result.enrollments.map((item) =>
          emailEnrollmentSchema.parse(item),
        ),
        pagination: result.pagination,
      };
    }
    case "enroll_email_subscriber": {
      const { sequenceId, ...payload } = rawInput;
      return emailEnrollmentSchema.parse(
        await enrollSubscriberInSequence(
          scope,
          String(sequenceId ?? ""),
          createEmailEnrollmentRequestSchema.parse(payload),
        ),
      );
    }
    case "exit_email_enrollment": {
      const { sequenceId, enrollmentId, ...payload } = rawInput;
      const { reason } = exitEmailEnrollmentRequestSchema.parse(payload);
      return emailEnrollmentSchema.parse(
        await exitEmailEnrollment(
          scope,
          String(sequenceId ?? ""),
          String(enrollmentId ?? ""),
          reason,
        ),
      );
    }
    case "emit_email_event": {
      return emitEmailEventResponseSchema.parse(
        await emitProjectEmailEvent(
          scope,
          emitEmailEventRequestSchema.parse(rawInput),
        ),
      );
    }
    case "get_email_automation_analytics": {
      return emailAutomationAnalyticsSchema.parse(
        await getEmailAutomationAnalytics(
          scope,
          emailAutomationAnalyticsQuerySchema.parse(rawInput),
        ),
      );
    }
  }
}
