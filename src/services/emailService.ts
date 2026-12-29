import { z } from 'zod'
import type { CreateEmailOptions } from 'resend'
import type { CreateEmailResponse, CreateBatchResponse } from 'resend'
import { getResendClient } from '../lib/resend.js'

/**
 * Default sender for all outgoing email. Emails are sent from a no-reply
 * address on the courses subdomain.
 */
export const EMAIL_FROM = 'Catherine Idalia <no-reply@courses.catherineidalia.co.uk>'

const RecipientFields = {
  to: z.union([z.string().email(), z.array(z.string().email()).min(1)]),
  from: z.string().optional(),
  replyTo: z.union([z.string().email(), z.array(z.string().email()).min(1)]).optional(),
  cc: z.union([z.string().email(), z.array(z.string().email()).min(1)]).optional(),
  bcc: z.union([z.string().email(), z.array(z.string().email()).min(1)]).optional(),
  tags: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
}

const EmailSchema = z.object({
  ...RecipientFields,
  subject: z.string().min(1),
  html: z.string().min(1),
  text: z.string().optional(),
})

const EmailBatchSchema = z.array(EmailSchema).min(1)

/**
 * Email rendered from a template created in the Resend dashboard. Subject
 * and body live in the template itself; `variables` fill in the placeholders
 * (e.g. {{name}}) defined there.
 */
const TemplateEmailSchema = z.object({
  ...RecipientFields,
  templateId: z.string().min(1),
  variables: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
})

const TemplateEmailBatchSchema = z.array(TemplateEmailSchema).min(1)

export type EmailInput = z.input<typeof EmailSchema>
export type TemplateEmailInput = z.input<typeof TemplateEmailSchema>

/**
 * Error thrown when Resend reports a failure to send email(s).
 */
export class EmailSendError extends Error {
  constructor(
    message: string,
    public readonly resendError: unknown,
  ) {
    super(message)
    this.name = 'EmailSendError'
  }
}

/**
 * Fills in the default sender and validates a single email input.
 * Throws a ZodError if the input is invalid.
 */
export function parseEmailInput(input: EmailInput): CreateEmailOptions {
  const parsed = EmailSchema.parse(input)
  const { from, ...rest } = parsed
  return { ...rest, from: from ?? EMAIL_FROM }
}

/**
 * Fills in the default sender and validates a single template email input.
 * Throws a ZodError if the input is invalid.
 */
export function parseTemplateEmailInput(input: TemplateEmailInput): CreateEmailOptions {
  const parsed = TemplateEmailSchema.parse(input)
  const { templateId, variables, from, ...rest } = parsed
  return {
    ...rest,
    from: from ?? EMAIL_FROM,
    template: variables ? { id: templateId, variables } : { id: templateId },
  }
}

function unwrapEmailResponse(
  response: CreateEmailResponse,
  what: string,
): string {
  if (response.error) {
    throw new EmailSendError(
      `Resend failed to send ${what}: ${response.error.name ?? 'unknown'}${response.error.message ? ` — ${response.error.message}` : ''}`,
      response.error,
    )
  }
  if (!response.data) {
    throw new EmailSendError(`Resend returned no data for the sent ${what}`, response)
  }
  return response.data.id
}

function unwrapBatchResponse(
  response: CreateBatchResponse<any>,
): string[] {
  if (response.error) {
    throw new EmailSendError(
      `Resend failed to send batch: ${response.error.name ?? 'unknown'}${response.error.message ? ` — ${response.error.message}` : ''}`,
      response.error,
    )
  }
  if (!response.data) {
    throw new EmailSendError('Resend returned no data for the sent batch', response)
  }
  return response.data.data.map((email) => email.id)
}

/**
 * Sends a single email via Resend.
 *
 * Defaults the sender to the Catherine Idalia no-reply address unless the
 * input provides its own `from`. Throws if RESEND_API_KEY is not configured,
 * the input is invalid, or Resend reports an error.
 */
export async function sendEmail(input: EmailInput): Promise<string> {
  const payload = parseEmailInput(input)
  const response = await getResendClient().emails.send(payload)
  return unwrapEmailResponse(response, 'email')
}

/**
 * Sends a single email rendered from a Resend dashboard template.
 *
 * The template (subject, body and styling) is created and edited by
 * Catherine in the Resend dashboard; this only supplies the template id
 * and the variable values that fill its placeholders.
 *
 * Defaults the sender to the Catherine Idalia no-reply address unless the
 * input provides its own `from`. Throws if RESEND_API_KEY is not configured,
 * the input is invalid, or Resend reports an error.
 */
export async function sendTemplateEmail(input: TemplateEmailInput): Promise<string> {
  const payload = parseTemplateEmailInput(input)
  const response = await getResendClient().emails.send(payload)
  return unwrapEmailResponse(response, 'template email')
}

/**
 * Sends a batch of emails via Resend in a single API call.
 *
 * Every email in the batch defaults the sender to the Catherine Idalia
 * no-reply address unless it provides its own `from`. Throws if
 * RESEND_API_KEY is not configured, any email in the batch is invalid, or
 * Resend reports an error.
 */
export async function sendBatchEmails(inputs: EmailInput[]): Promise<string[]> {
  const parsed = EmailBatchSchema.parse(inputs)
  const payload: CreateEmailOptions[] = parsed.map((email) => parseEmailInput(email))
  const response = await getResendClient().batch.send(payload)
  return unwrapBatchResponse(response)
}

/**
 * Sends a batch of template emails via Resend in a single API call.
 *
 * Each entry names a published Resend dashboard template and the variable
 * values that fill its placeholders. Defaults the sender to the Catherine
 * Idalia no-reply address unless an entry provides its own `from`. Throws if
 * RESEND_API_KEY is not configured, any email in the batch is invalid, or
 * Resend reports an error.
 */
export async function sendTemplateBatchEmails(inputs: TemplateEmailInput[]): Promise<string[]> {
  const parsed = TemplateEmailBatchSchema.parse(inputs)
  const payload: CreateEmailOptions[] = parsed.map((email) => parseTemplateEmailInput(email))
  const response = await getResendClient().batch.send(payload)
  return unwrapBatchResponse(response)
}