import type { Request, Response, NextFunction } from 'express'
import { getAuthWithBypass } from '../lib/auth-helper.js'
import { isSuperAdmin } from '../services/userService.js'

/**
 * Gates content management routes (POST/PATCH /courses) to super admins.
 *
 * The caller must present a Clerk session (routes are mounted after
 * clerkMiddleware) whose user exists in the local users table with
 * superAdmin = true. The internal API key alone is not sufficient — it
 * authenticates the BFF, not the individual caller.
 *
 * In non-production with BYPASS_AUTH=true there is no real Clerk user, so
 * the check is skipped, mirroring getAuthWithBypass.
 */
export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (process.env.NODE_ENV !== 'production' && process.env.BYPASS_AUTH === 'true') {
    return next()
  }

  const { userId, isAuthenticated } = getAuthWithBypass(req)
  if (!isAuthenticated || !userId) {
    return res.status(401).json({ success: false, error: 'Unauthorized' })
  }

  const admin = await isSuperAdmin(userId)
  if (!admin) {
    return res.status(403).json({ success: false, error: 'Forbidden' })
  }

  next()
}