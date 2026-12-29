import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('../../src/lib/resend.js', () => ({
  getResendClient: vi.fn(),
}))

import { getResendClient } from '../../src/lib/resend.js'
import {
  EMAIL_FROM,
  EmailSendError,
  sendEmail,
  sendBatchEmails,
  sendTemplateEmail,
  sendTemplateBatchEmails,
  parseEmailInput,
  parseTemplateEmailInput,
} from '../../src/services/emailService.js'

const mockEmailsSend = vi.fn()
const mockBatchSend = vi.fn()

function applyMocks() {
  vi.mocked(getResendClient).mockReturnValue({
    emails: { send: mockEmailsSend },
    batch: { send: mockBatchSend },
  } as any)
}

const VALID_EMAIL = {
  to: 'student@example.com',
  subject: 'Welcome',
  html: '<p>it works!</p>',
}

const VALID_TEMPLATE_EMAIL = {
  templateId: 'tmpl_123',
  to: 'student@example.com',
  variables: { name: 'Ada' },
}

describe('services/emailService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    applyMocks()
  })

  describe('EMAIL_FROM', () => {
    it('is the Catherine Idalia no-reply address', () => {
      expect(EMAIL_FROM).toBe('Catherine Idalia <no-reply@courses.catherineidalia.co.uk>')
    })
  })

  describe('parseEmailInput', () => {
    it('defaults the sender to EMAIL_FROM', () => {
      const result = parseEmailInput(VALID_EMAIL)
      expect(result.from).toBe(EMAIL_FROM)
    })

    it('keeps a caller-provided from address', () => {
      const result = parseEmailInput({ ...VALID_EMAIL, from: 'Other <hi@example.com>' })
      expect(result.from).toBe('Other <hi@example.com>')
    })

    it('passes through optional fields', () => {
      const result = parseEmailInput({
        ...VALID_EMAIL,
        text: 'it works!',
        replyTo: ['help@example.com', 'support@example.com'],
        cc: ['a@example.com', 'b@example.com'],
        bcc: ['c@example.com', 'd@example.com'],
        tags: [{ name: 'category', value: 'onboarding' }],
      })
      expect(result.text).toBe('it works!')
      expect(result.replyTo).toEqual(['help@example.com', 'support@example.com'])
      expect(result.cc).toEqual(['a@example.com', 'b@example.com'])
      expect(result.bcc).toEqual(['c@example.com', 'd@example.com'])
      expect(result.tags).toEqual([{ name: 'category', value: 'onboarding' }])
    })

    it('rejects an empty recipient list', () => {
      expect(() => parseEmailInput({ ...VALID_EMAIL, to: [] })).toThrow()
      expect(() => parseEmailInput({ ...VALID_EMAIL, cc: [] })).toThrow()
    })

    it('throws when required fields are missing or invalid', () => {
      expect(() => parseEmailInput({ subject: 'x', html: '<p>y</p>' } as any)).toThrow()
      expect(() => parseEmailInput({ ...VALID_EMAIL, to: 'not-an-email' })).toThrow()
      expect(() => parseEmailInput({ ...VALID_EMAIL, subject: '' })).toThrow()
      expect(() => parseEmailInput({ ...VALID_EMAIL, html: '' })).toThrow()
    })
  })

  describe('sendEmail', () => {
    it('sends the email with the default sender and returns the email id', async () => {
      mockEmailsSend.mockResolvedValue({ data: { id: 'email-123' }, error: null })

      const id = await sendEmail(VALID_EMAIL)

      expect(id).toBe('email-123')
      expect(mockEmailsSend).toHaveBeenCalledWith({
        to: 'student@example.com',
        subject: 'Welcome',
        html: '<p>it works!</p>',
        from: EMAIL_FROM,
      })
    })

    it('accepts a list of recipients', async () => {
      mockEmailsSend.mockResolvedValue({ data: { id: 'email-456' }, error: null })

      await sendEmail({ ...VALID_EMAIL, to: ['a@example.com', 'b@example.com'] })

      expect(mockEmailsSend).toHaveBeenCalledWith(
        expect.objectContaining({ to: ['a@example.com', 'b@example.com'] }),
      )
    })

    it('throws EmailSendError when Resend reports an error', async () => {
      mockEmailsSend.mockResolvedValue({
        data: null,
        error: { name: 'validation_error', message: 'Invalid "from" address' },
      })

      await expect(sendEmail(VALID_EMAIL)).rejects.toThrow(EmailSendError)
      await expect(sendEmail(VALID_EMAIL)).rejects.toThrow(
        /^Resend failed to send email: validation_error — Invalid "from" address$/,
      )
    })

    it('throws EmailSendError when Resend returns no data', async () => {
      mockEmailsSend.mockResolvedValue({ data: null, error: null })

      await expect(sendEmail(VALID_EMAIL)).rejects.toThrow(EmailSendError)
      await expect(sendEmail(VALID_EMAIL)).rejects.toThrow(
        /^Resend returned no data for the sent email$/,
      )
    })

    it('formats the error message with fallbacks when name and message are absent', async () => {
      mockEmailsSend.mockResolvedValue({ data: null, error: {} })

      await expect(sendEmail(VALID_EMAIL)).rejects.toThrow(
        /^Resend failed to send email: unknown$/,
      )
    })

    it('names the thrown error EmailSendError and keeps the Resend error', async () => {
      const resendError = { name: 'rate_limit_exceeded', message: 'Too many requests' }
      mockEmailsSend.mockResolvedValue({ data: null, error: resendError })

      const err = await sendEmail(VALID_EMAIL).catch((e) => e)
      expect(err).toBeInstanceOf(EmailSendError)
      expect(err.name).toBe('EmailSendError')
      expect(err.resendError).toBe(resendError)
    })

    it('propagates validation errors without calling Resend', async () => {
      await expect(sendEmail({ subject: 'x', html: '<p>y</p>' } as any)).rejects.toThrow()
      expect(mockEmailsSend).not.toHaveBeenCalled()
    })
  })

  describe('sendBatchEmails', () => {
    const BATCH = [VALID_EMAIL, { ...VALID_EMAIL, to: 'other@example.com', subject: 'Hello' }]

    it('sends the batch with default senders and returns the email ids', async () => {
      mockBatchSend.mockResolvedValue({
        data: { data: [{ id: 'email-1' }, { id: 'email-2' }] },
        error: null,
      })

      const ids = await sendBatchEmails(BATCH)

      expect(ids).toEqual(['email-1', 'email-2'])
      expect(mockBatchSend).toHaveBeenCalledWith([
        expect.objectContaining({ to: 'student@example.com', from: EMAIL_FROM }),
        expect.objectContaining({ to: 'other@example.com', from: EMAIL_FROM }),
      ])
    })

    it('throws EmailSendError when Resend reports an error', async () => {
      mockBatchSend.mockResolvedValue({
        data: null,
        error: { name: 'validation_error', message: 'Batch too large' },
      })

      await expect(sendBatchEmails(BATCH)).rejects.toThrow(EmailSendError)
      await expect(sendBatchEmails(BATCH)).rejects.toThrow(
        /^Resend failed to send batch: validation_error — Batch too large$/,
      )
    })

    it('throws EmailSendError when Resend returns no data', async () => {
      mockBatchSend.mockResolvedValue({ data: null, error: null })

      await expect(sendBatchEmails(BATCH)).rejects.toThrow(EmailSendError)
      await expect(sendBatchEmails(BATCH)).rejects.toThrow(
        /^Resend returned no data for the sent batch$/,
      )
    })

    it('formats the error message with fallbacks when name and message are absent', async () => {
      mockBatchSend.mockResolvedValue({ data: null, error: {} })

      await expect(sendBatchEmails(BATCH)).rejects.toThrow(
        /^Resend failed to send batch: unknown$/,
      )
    })

    it('rejects an empty batch without calling Resend', async () => {
      await expect(sendBatchEmails([])).rejects.toThrow()
      expect(mockBatchSend).not.toHaveBeenCalled()
    })

    it('rejects the whole batch when any email is invalid', async () => {
      await expect(sendBatchEmails([VALID_EMAIL, { to: 'nope' } as any])).rejects.toThrow()
      expect(mockBatchSend).not.toHaveBeenCalled()
    })
  })

  describe('parseTemplateEmailInput', () => {
    it('builds a template payload with variables and the default sender', () => {
      const result = parseTemplateEmailInput(VALID_TEMPLATE_EMAIL)
      expect(result).toEqual({
        to: 'student@example.com',
        from: EMAIL_FROM,
        template: { id: 'tmpl_123', variables: { name: 'Ada' } },
      })
    })

    it('omits variables when none are given', () => {
      const result = parseTemplateEmailInput({ templateId: 'tmpl_123', to: 'a@example.com' })
      expect(result.template).toEqual({ id: 'tmpl_123' })
    })

    it('keeps a caller-provided from address', () => {
      const result = parseTemplateEmailInput({ ...VALID_TEMPLATE_EMAIL, from: 'Other <hi@example.com>' })
      expect(result.from).toBe('Other <hi@example.com>')
    })

    it('throws when the template id or recipient is missing or invalid', () => {
      expect(() => parseTemplateEmailInput({ to: 'a@example.com' } as any)).toThrow()
      expect(() => parseTemplateEmailInput({ templateId: '', to: 'a@example.com' })).toThrow()
      expect(() => parseTemplateEmailInput({ templateId: 'tmpl_1', to: 'nope' })).toThrow()
    })
  })

  describe('sendTemplateEmail', () => {
    it('sends the template email and returns the email id', async () => {
      mockEmailsSend.mockResolvedValue({ data: { id: 'email-777' }, error: null })

      const id = await sendTemplateEmail(VALID_TEMPLATE_EMAIL)

      expect(id).toBe('email-777')
      expect(mockEmailsSend).toHaveBeenCalledWith({
        to: 'student@example.com',
        from: EMAIL_FROM,
        template: { id: 'tmpl_123', variables: { name: 'Ada' } },
      })
    })

    it('throws EmailSendError when Resend reports an error', async () => {
      mockEmailsSend.mockResolvedValue({
        data: null,
        error: { name: 'not_found', message: 'Template not found' },
      })

      await expect(sendTemplateEmail(VALID_TEMPLATE_EMAIL)).rejects.toThrow(EmailSendError)
      await expect(sendTemplateEmail(VALID_TEMPLATE_EMAIL)).rejects.toThrow(
        /^Resend failed to send template email: not_found — Template not found$/,
      )
    })

    it('propagates validation errors without calling Resend', async () => {
      await expect(sendTemplateEmail({ to: 'a@example.com' } as any)).rejects.toThrow()
      expect(mockEmailsSend).not.toHaveBeenCalled()
    })
  })

  describe('sendTemplateBatchEmails', () => {
    const TEMPLATE_BATCH = [
      VALID_TEMPLATE_EMAIL,
      { ...VALID_TEMPLATE_EMAIL, to: 'other@example.com', variables: { name: 'Grace' } },
    ]

    it('sends the template batch and returns the email ids', async () => {
      mockBatchSend.mockResolvedValue({
        data: { data: [{ id: 'email-1' }, { id: 'email-2' }] },
        error: null,
      })

      const ids = await sendTemplateBatchEmails(TEMPLATE_BATCH)

      expect(ids).toEqual(['email-1', 'email-2'])
      expect(mockBatchSend).toHaveBeenCalledWith([
        expect.objectContaining({
          to: 'student@example.com',
          from: EMAIL_FROM,
          template: { id: 'tmpl_123', variables: { name: 'Ada' } },
        }),
        expect.objectContaining({
          to: 'other@example.com',
          template: { id: 'tmpl_123', variables: { name: 'Grace' } },
        }),
      ])
    })

    it('throws EmailSendError when Resend reports an error', async () => {
      mockBatchSend.mockResolvedValue({
        data: null,
        error: { name: 'validation_error', message: 'Bad template' },
      })

      await expect(sendTemplateBatchEmails(TEMPLATE_BATCH)).rejects.toThrow(EmailSendError)
    })

    it('rejects an empty batch without calling Resend', async () => {
      await expect(sendTemplateBatchEmails([])).rejects.toThrow()
      expect(mockBatchSend).not.toHaveBeenCalled()
    })

    it('rejects the whole batch when any email is invalid', async () => {
      await expect(sendTemplateBatchEmails([VALID_TEMPLATE_EMAIL, { to: 'nope' } as any])).rejects.toThrow()
      expect(mockBatchSend).not.toHaveBeenCalled()
    })
  })
})