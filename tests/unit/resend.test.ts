import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import { Resend } from 'resend'
import { getResendClient, isResendConfigured, __resetResendClient } from '../../src/lib/resend.js'

const TEST_KEY = 're_test_fake_key_for_unit_tests'

describe('lib/resend', () => {
  const originalKey = process.env.RESEND_API_KEY

  beforeEach(() => {
    delete process.env.RESEND_API_KEY
    __resetResendClient()
  })

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.RESEND_API_KEY
    } else {
      process.env.RESEND_API_KEY = originalKey
    }
    __resetResendClient()
  })

  describe('isResendConfigured', () => {
    it('is false when RESEND_API_KEY is not set', () => {
      expect(isResendConfigured()).toBe(false)
    })

    it('is true when RESEND_API_KEY is set', () => {
      process.env.RESEND_API_KEY = TEST_KEY
      expect(isResendConfigured()).toBe(true)
    })
  })

  describe('getResendClient', () => {
    it('throws when RESEND_API_KEY is not set', () => {
      expect(() => getResendClient()).toThrow('RESEND_API_KEY is not set')
    })

    it('returns a Resend client when configured', () => {
      process.env.RESEND_API_KEY = TEST_KEY
      expect(getResendClient()).toBeInstanceOf(Resend)
    })

    it('caches the client across calls', () => {
      process.env.RESEND_API_KEY = TEST_KEY
      const first = getResendClient()
      const second = getResendClient()
      expect(first).toBe(second)
    })

    it('creates a new client after a reset', () => {
      process.env.RESEND_API_KEY = TEST_KEY
      const first = getResendClient()
      __resetResendClient()
      const second = getResendClient()
      expect(first).not.toBe(second)
      expect(second).toBeInstanceOf(Resend)
    })
  })
})