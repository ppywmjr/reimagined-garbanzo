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

  const result = await checkoutService.createCheckoutUrl(parse.data)
  if ('notFound' in result) {
    return res.status(404).json({ success: false, error: 'Plan not found' })
  }

  res.status(200).json({ checkoutUrl: result.checkoutUrl })
})

export default router