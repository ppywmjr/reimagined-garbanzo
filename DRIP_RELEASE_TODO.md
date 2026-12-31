# Drip Release — Go-Live TODO

> Feature implemented (see `project-planning/video-drip-release/PLAN.md`).
> These are the manual/operational steps remaining before the Flutters course
> can sell with daily drip release. Nothing here is code.

## 1. Database (Neon)

- [ ] Apply the migration `prisma/migrations/20261229000000_add_drip_release`
      to the production DB (from `reimagined-garbanzo/`):
      `pnpm exec prisma migrate deploy` (with the prod `DIRECT_URL`/`DATABASE_URL`
      env). Locally: `prisma migrate dev`.
- [ ] Verify the Flutters course exists with its 14 videos linked
      (`course_videos`, positions 1–14) and `isPublished: true`.

## 2. Stripe (live keys)

- [ ] Create Product **"Flutters Course — Early Cohort"** + Price (one-time,
      the course price). Record `price_...`.
- [ ] Create Product **"Flutters Course — Late Cohort"** + Price (**same
      price**). Record `price_...`.
- [ ] Decide whether to keep both checkout links live at all times (accepted
      behaviour: buying the "late" plan during the cohort just starts a
      private cohort from the purchase day — harmless) or gate the late link
      manually until 2027-01-31.

## 3. Seed the plans + course config

From `reimagined-garbanzo/`:

```sh
pnpm tsx scripts/seed-flutters-drip.ts \
  --course-id <flutters-course-uuid> \
  --early-price price_EARLY \
  --late-price price_LATE \
  --price-pence <price in pence> \
  --cohort-start 2027-01-18 \
  --day-count 14
```

- [ ] Run against the sandbox DB first; verify with
      `GET /courses/:id/plans/current` that the **early** plan is returned
      before 2027-01-31 and the **late** plan after.
- [ ] Run against production when ready.

## 4. Email (Resend)

- [ ] Confirm `RESEND_API_KEY` is set in Railway env (already used by the
      existing email service).
- [ ] Confirm the sender domain `courses.catherineidalia.co.uk` is verified
      in Resend (existing emails depend on it).
- [ ] Optional: create a Resend dashboard template and swap
      `buildReleaseEmail` in `src/services/releaseEmailService.ts` to use
      `sendTemplateEmail` — not required; inline HTML is used by default.

## 5. Daily email trigger (GitHub Actions)

Railway free tier has no cron jobs, so `.github/workflows/drip-release.yml`
runs twice daily (06:05 / 18:05 UTC) and calls
`POST /internal/drip/emails` on the backend.

- [ ] Add repository secret **`INTERNAL_API_SECRET`** (same value as the
      backend env var on Railway) — required or the workflow fails fast.
- [ ] Optional repository variable **`DRIP_EMAILS_URL`** if the backend URL
      differs from `https://reimagined-garbanzo-production.up.railway.app`.
- [ ] Test manually: Actions tab → "Drip release emails" → Run workflow.
      Expect HTTP 200 and a JSON result (`sent/failed/skipped/...`).
- [ ] First run on a sleeping free-tier service may need its retries (the
      workflow retries 6 times with backoff — by design).

## 6. Sandbox dry run (recommended before go-live)

- [ ] Set `DRIP_EMAIL_DRY_RUN=true` on the backend to log emails instead of
      sending (no `ReleaseEmail` rows are recorded in dry-run mode).
- [ ] Sandbox E2E with the Stripe test card:
      - Buy the **early** plan → course page shows all videos locked with
        "Unlocks 18 January 2027" (or the configured cohort date).
      - Time-travel: update the subscription's `cohort_start_date` in the
        sandbox DB to a past date → videos unlock one per day; the workflow
        run emails the newly released ones.
      - Buy the **late** plan → day-of-purchase video unlocks immediately,
        next video the following London day.
      - Mid-course purchase → catch-up bundle visible at once, no catch-up
        emails, first email arrives the next day.

## 7. Frontend deploy

- [ ] Deploy `turbo-octo-pancake` (uses `GET /courses/:id/plans/current` and
      the `releasedAt` field; falls back gracefully to the old behaviour
      against an older backend).

## Notes / operational rules

- **Activation codes do not work with drip courses** (by design — the code
  path doesn't stamp cohorts). Don't mint codes for drip plans.
- A resubscription is treated as totally new: fresh fulfilment → fresh cohort.
- Day boundaries are Europe/London midnight (London midnight = 4pm the
  previous day in California — accepted).
- To re-release the same course next year: create new Stripe products/prices
  and new Early/Late plans via the seed script with a new `--cohort-start`;
  the course itself needs no changes.