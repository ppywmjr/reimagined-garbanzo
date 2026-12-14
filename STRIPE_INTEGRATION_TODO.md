# Stripe Integration TODO

Single source of truth for the Stripe Checkout integration (hosted page, one-time
purchase). Hosted Stripe Checkout redirect flow — Scenario B (no prior Checkout
Session call existed; a new one was added).

## How the integration works

1. User clicks **Proceed to payment** on a course page → BFF
   `POST /api/plans/[planId]/checkout` → backend `POST /plans/:planId/subscribe`.
2. Backend (`src/services/checkoutService.ts`) creates a Stripe **Checkout
   Session** (`mode: "payment"`) using the plan's `stripePriceId`, with
   `client_reference_id` = Clerk user id and `metadata = { clerkUserId, planId }`,
   then returns the hosted URL; the browser redirects to Stripe.
3. **Fulfilment (primary path):** Stripe sends `checkout.session.completed` to
   `POST /webhooks/stripe` (raw body, signature-verified).
   `src/services/fulfillmentService.ts` creates an `active` subscription row →
   the user immediately has access to the course via the existing
   plan↔course↔subscription model. Idempotent via the `webhook_events` table.
4. **Fallback (reconciliation):** the frontend success page
   (`/checkout/success?session_id=…`) calls BFF
   `POST /api/me/subscriptions/sync` → backend `POST /me/subscriptions/sync`,
   which asks Stripe directly what the user paid for and grants any missing
   subscription. This runs *before* the UI refreshes, so access is active the
   moment the user lands back on the site — even if the webhook never arrived
   or failed. Stripe's own webhook retries (500 → retry) are the second layer.

## Values to Replace

Done as of 2026-12-13 (verified by a live end-to-end smoke test against the
Stripe test API and the Neon DB): checkout session creation, signed webhook
delivery, subscription grant, and duplicate-event idempotency all pass.

| Field | Status |
|-------|--------|
| `STRIPE_SECRET_KEY` | ✅ set in [.env](.env) (`sk_test_51Tpo…`) |
| `STRIPE_WEBHOOK_SECRET` | ✅ set in [.env](.env) (`whsec_b2TU…`, endpoint `we_1UmFvHLagmEi3yvvFqg4PsF0` → `…/webhooks/stripe`, event `checkout.session.completed`) |
| Plan price | ✅ plan "Do You Love Me?" (`876a8b29-d3f8-483b-983c-a04849f425e8`) linked to course `94aebc29-…` with `price_1UmF7dLagmEi3yvvkC2jnbBl` (one-time £105.00) and activation code `LOVE-ME-2026` |
| `DOMAIN` | ⚠️ still `http://localhost:3000` — set to the **frontend** URL (Vercel) when deployed. Success/cancel pages live at `/checkout/success` and `/checkout/cancel` on this domain. |

**Still to do (deployment):**
- Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (same values as `.env`), and
  `DOMAIN` in the **Railway** dashboard env vars, and deploy the backend.
- Decide what to do with the stray empty-named plan (`078cb714-…`) already
  linked to this course — it has no price, so it renders as "Invite only".

## Configured Parameters

These parameters were configured in Checkout Studio and are already set
correctly in [src/services/checkoutService.ts](src/services/checkoutService.ts).

| Parameter | Value |
|-----------|-------|
| ui_mode | hosted_page (redirect flow; Stripe SDK 23.3.0 ≥ 21.0.0) |
| billing_address_collection | auto |
| phone_number_collection | { enabled: false } |
| automatic_tax | { enabled: false } |
| allow_promotion_codes | false |
| submit_type | auto |
| integration_identifier | hosted_web_0001 |
| origin_context | web |

Application-chosen values (replace once, real, not placeholders):

| Parameter | Value |
|-----------|-------|
| mode | `payment` (one-time purchase) |
| line_items[].price | `plan.stripePriceId` from the DB |
| success_url | `${DOMAIN}/checkout/success?session_id={CHECKOUT_SESSION_ID}` |
| cancel_url | `${DOMAIN}/checkout/cancel` |
| client_reference_id | Clerk user id |
| metadata | `{ clerkUserId, planId }` |

Notes:
- `payment_method_collection` is intentionally **not** sent — it only applies
  to `mode: "subscription"`.
- The API version is left empty on the Stripe client, per instructions.

## Setup and next steps

### 1. Environment variables
- Local: fill `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` / `DOMAIN` in
  `.env` (names match the code; server-only, no `VITE_` prefix).
- Railway (deployed backend): set the same three variables in the Railway
  dashboard. `DOMAIN` must be the deployed frontend URL there.
- Frontend needs no Stripe variables (hosted redirect; all secrets stay
  server-side).

### 2. Webhook endpoint — ✅ done
- Endpoint `we_1UmFvHLagmEi3yvvFqg4PsF0` created via the API:
  `https://reimagined-garbanzo-production.up.railway.app/webhooks/stripe`,
  event `checkout.session.completed`. Signing secret is in `.env`.
- Local development: `stripe listen --forward-to localhost:3011/webhooks/stripe`
  (and swap `STRIPE_WEBHOOK_SECRET` for the printed `whsec_...` while doing so).

### 3. Plan / course data (Neon DB) — ✅ done
Already run (idempotent — re-run only if you change the price/code):

```bash
pnpm tsx scripts/seed-course-plan.ts \
  --name "Do You Love Me?" \
  --course-id 94aebc29-65c5-4fe4-8f7e-4c54f9d3ec84 \
  --price price_XXXXXXXXXXXX \
  --price-pence 2500 \
  --code LOVE-ME-2026
```

- Idempotent — safe to re-run (e.g. to set the price later).
- Note: the DB currently also contains a plan with an **empty name** linked to
  this course (`078cb714-…`). It has no price so it renders as "Invite only";
  consider deleting it to avoid a confusing catalog card.

### 4. New files

```
reimagined-garbanzo/
  src/lib/stripe.ts                     # Stripe client (lazy, no API version)
  src/routes/webhookRoutes.ts           # POST /webhooks/stripe (raw body, idempotent)
  src/services/fulfillmentService.ts    # grant access + reconciliation sync
  scripts/seed-course-plan.ts           # plan/course-link/activation-code setup
  STRIPE_INTEGRATION_TODO.md            # this file
turbo-octo-pancake/
  app/checkout/success/page.tsx         # sync-then-redirect landing page
  app/checkout/cancel/page.tsx
  app/api/me/subscriptions/sync/route.ts  # BFF → backend sync
```

Modified: `src/app.ts` (webhook route before `express.json`),
`src/services/checkoutService.ts`, `src/routes/checkoutRoutes.ts`,
`src/routes/meRoutes.ts` (added `POST /me/subscriptions/sync`),
frontend `SubscribeActions.tsx`, `app/courses/[id]/page.tsx`.

### 5. Testing
- Use Stripe test card `4242 4242 4242 4242`, any future expiry, any CVC.
- Happy path: buy with test card → success page → "My Courses" shows the
  course; course page shows videos, no purchase UI, "Have a code?" still
  visible.
- Fallback drill: temporarily clear `STRIPE_WEBHOOK_SECRET` (or disable the
  endpoint), pay, land on success — the sync path must still unlock the
  course. Then restore the secret and resend the event from the Dashboard;
  no duplicate subscription is created (idempotency).
- Activation code path: existing `SAFRA-SIGIL-2026`-style codes unchanged; a
  code for the new plan can be minted via the seed script `--code` flag.

### 6. Resources
- https://support.stripe.com
- https://docs.stripe.com/mcp