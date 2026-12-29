import { Resend } from 'resend'

let client: Resend | null = null

/**
 * Returns the shared Resend client, constructed lazily from
 * RESEND_API_KEY.
 *
 * Throws if RESEND_API_KEY is not configured; callers that can degrade
 * gracefully should check `isResendConfigured()` first.
 */
export function getResendClient(): Resend {
  if (!client) {
    const key = process.env.RESEND_API_KEY
    if (!key) {
      throw new Error('RESEND_API_KEY is not set')
    }
    client = new Resend(key)
  }
  return client
}

export function isResendConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY)
}

/* v8 ignore next 3 -- test helper: reset the cached client between tests */
export function __resetResendClient(): void {
  client = null
}