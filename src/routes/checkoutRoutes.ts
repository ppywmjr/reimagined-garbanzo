import { Router } from 'express'
import { z } from 'zod'
import { getAuthWithBypass } from '../lib/auth-helper.js'
import * as checkoutService from '../services/checkoutService.js'

/**
 * Front-end-facing checkout route (contract: the front end's mock upstream
 * service). Mounted after clerkMiddleware so the user's Clerk JWT is honoured.
 *
 * POST /plans/:planId/subscribe
 *   200 -> { "checkoutUrl": "https://..." }   (no `success` wrapper — the BFF
 *          passes this response through verbatim to the browser)
 *   401 -> not signed in
 *   404 -> plan does not exist
 *   422 -> plan exists but is not purchasable online (no Stripe price set)
 *   503 -> Stripe is not configured on the server
 */
const router = Router()

router.post('/plans/:planId/subscribe', async (req, res) => {
  const { userId, isAuthenticated } = getAuthWithBypass(req)
  if (!isAuthenticated || !userId) {
    return res.status(401).json({ success: false, error: 'Unauthorized' })
  }

  const parse = z.uuid().safeParse(req.params.planId)
  if (!parse.success) {
    return res.status(400).json({ success: false, error: 'Invalid plan ID format' })
  }

  const result = await checkoutService.createCheckoutUrl(parse.data, userId)
  if ('notFound' in result) {
    return res.status(404).json({ success: false, error: 'Plan not found' })
  }
  if ('notPurchasable' in result) {
    return res.status(422).json({
      success: false,
      error: 'This plan is not available for purchase. Try an activation code instead.',
    })
  }
  if ('stripeUnavailable' in result) {
    return res.status(503).json({ success: false, error: 'Payment service is unavailable' })
  }

  res.status(200).json({ checkoutUrl: result.checkoutUrl })
})

export default router