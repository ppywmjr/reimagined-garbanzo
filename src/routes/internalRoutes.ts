import { Router } from 'express'
import { runReleaseEmails } from '../services/releaseEmailService.js'

/**
 * Internal (machine-to-machine) endpoints, protected by the `internalApiKey`
 * middleware applied globally in app.ts (`x-internal-api-key` header).
 *
 * Called by the GitHub Actions schedule workflow (`.github/workflows/
 * drip-release.yml`) because Railway's free tier has no cron jobs — the
 * external request also wakes the service if it has gone to sleep.
 */
const router = Router()

/**
 * Runs one drip-release email pass: emails every subscriber about videos
 * released for their cohort since their last pass. Idempotent — safe to call
 * any number of times (the workflow runs it twice daily as a safety net).
 */
router.post('/internal/drip/emails', async (_req, res) => {
  try {
    const result = await runReleaseEmails()
    res.status(200).json({ success: true, data: result })
  } catch (err) {
    console.error('[Drip emails] run failed:', err)
    res.status(500).json({ success: false, error: 'Drip email run failed' })
  }
})

export default router