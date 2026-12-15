import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import Stripe from 'stripe'
import { getStripeClient, isStripeConfigured, __resetStripeClient } from '../../src/lib/stripe.js'

const TEST_KEY = 'sk_test_fake_key_for_unit_tests'

describe('lib/stripe', () => {
  const originalKey = process.env.STRIPE_SECRET_KEY

  beforeEach(() => {
    delete process.env.STRIPE_SECRET_KEY
    __resetStripeClient()
  })

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.STRIPE_SECRET_KEY
    } else {
      process.env.STRIPE_SECRET_KEY = originalKey
    }
    __resetStripeClient()
  })

  describe('isStripeConfigured', () => {
    it('is false when STRIPE_SECRET_KEY is not set', () => {
      expect(isStripeConfigured()).toBe(false)
    })

    it('is true when STRIPE_SECRET_KEY is set', () => {
      process.env.STRIPE_SECRET_KEY = TEST_KEY
      expect(isStripeConfigured()).toBe(true)
    })
  })

  describe('getStripeClient', () => {
    it('throws when STRIPE_SECRET_KEY is not set', () => {
      expect(() => getStripeClient()).toThrow('STRIPE_SECRET_KEY is not set')
    })

    it('returns a Stripe client when configured', () => {
      process.env.STRIPE_SECRET_KEY = TEST_KEY
      expect(getStripeClient()).toBeInstanceOf(Stripe)
    })

    it('caches the client across calls', () => {
      process.env.STRIPE_SECRET_KEY = TEST_KEY
      const first = getStripeClient()
      const second = getStripeClient()
      expect(first).toBe(second)
    })

    it('creates a new client after a reset', () => {
      process.env.STRIPE_SECRET_KEY = TEST_KEY
      const first = getStripeClient()
      __resetStripeClient()
      const second = getStripeClient()
      expect(first).not.toBe(second)
      expect(second).toBeInstanceOf(Stripe)
    })
  })
})