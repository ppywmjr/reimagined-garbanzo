import { getPrismaClient } from '../lib/prisma.js'
import { activeSubscriptionFilter } from '../lib/subscriptionFilter.js'
import * as activationCodeService from './activationCodeService.js'

/**
 * Activates a plan for a user with an activation code.
 *
 * The HTTP contract (shared with the front end's upstream mock):
 *  - invalid code           -> 400 "Invalid code"
 *  - plan missing for code  -> 400
 *  - already subscribed     -> 409 "You already have a subscription to this plan"
 *  - success                -> 201 { success: true }
 */
export async function createUserSubscription(
  clerkUserId: string,
  activationCode: string,
): Promise<
  | { success: true }
  | { success: false; status: number; error: string }
> {
  const validated = await activationCodeService.validateActivationCode(activationCode)
  if (!validated) {
    return { success: false, status: 400, error: 'Invalid code' } as const
  }

  const planExists = await getPrismaClient().plan.findUnique({
    where: { id: validated.planId },
  })

  if (!planExists) {
    return { success: false, status: 400, error: 'Plan not found for this activation code' } as const
  }

  // Check if user already has an active subscription to the same plan
  const existingSubscription = await getPrismaClient().subscription.findFirst({
    where: {
      ...activeSubscriptionFilter(clerkUserId),
      planId: validated.planId,
    },
  })

  if (existingSubscription) {
    return { success: false, status: 409, error: 'You already have a subscription to this plan' } as const
  }

  await getPrismaClient().subscription.create({
    data: {
      user: {
        connectOrCreate: {
          where: { clerkUserId },
          create: {
            email: 'activated@example.com',
            clerkUserId,
            displayName: 'Activated User',
          },
        },
      },
      plan: {
        connect: { id: validated.planId },
      },
      status: 'active',
    },
  })

  return { success: true } as const
}
