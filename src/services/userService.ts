import { Prisma } from '../../prisma/generated/client.js'
import { getPrismaClient } from '../lib/prisma.js'

export async function createUser(data: {
  clerkUserId: string
  email: string
  displayName?: string
}): Promise<{ user: Prisma.UserModel; created: boolean }> {
  const db = getPrismaClient()
  try {
    const user = await db.user.create({
      data: {
        clerkUserId: data.clerkUserId,
        email: data.email,
        displayName: data.displayName,
      },
    })
    return { user, created: true }
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const user = await db.user.findUniqueOrThrow({ where: { clerkUserId: data.clerkUserId } })
      return { user, created: false }
    }
    throw err
  }
}

export async function getAllUsers(limit: number, offset: number) {
  const [users, total] = await Promise.all([
    getPrismaClient().user.findMany({ take: limit, skip: offset }),
    getPrismaClient().user.count(),
  ])
  return { users, total }
}

export async function getUserById(id: string) {
  return getPrismaClient().user.findUnique({ where: { id } })
}

/**
 * The caller's own profile for GET /me — carries the superAdmin flag the
 * front end's admin area uses to decide whether to render admin UI. Null
 * when the Clerk user has no local row yet.
 */
export async function getProfileByClerkUserId(clerkUserId: string) {
  return getPrismaClient().user.findUnique({
    where: { clerkUserId },
    select: { id: true, email: true, displayName: true, superAdmin: true },
  })
}

/**
 * Whether the Clerk user exists in the local users table and carries the
 * superAdmin flag. Used by the requireAdmin middleware to gate content
 * management routes (the /admin namespace and POST/PATCH /courses).
 */
export async function isSuperAdmin(clerkUserId: string): Promise<boolean> {
  const user = await getPrismaClient().user.findUnique({
    where: { clerkUserId },
    select: { superAdmin: true },
  })
  return user?.superAdmin ?? false
}
