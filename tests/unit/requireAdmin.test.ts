import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { Request, Response, NextFunction } from 'express'

vi.mock('../../src/lib/auth-helper.js', () => ({
  getAuthWithBypass: vi.fn(),
}))

vi.mock('../../src/services/userService.js', () => ({
  isSuperAdmin: vi.fn(),
}))

import { requireAdmin } from '../../src/middleware/requireAdmin.js'
import { getAuthWithBypass } from '../../src/lib/auth-helper.js'
import { isSuperAdmin } from '../../src/services/userService.js'

interface CapturedResponse {
  statusCode: number | null
  body: unknown
}

function makeReqRes() {
  const captured: CapturedResponse = { statusCode: null, body: undefined }
  const req = {} as Request
  const res = {
    status(code: number) {
      captured.statusCode = code
      return this
    },
    json(body: unknown) {
      captured.body = body
      return this
    },
  } as unknown as Response
  const next = vi.fn() as unknown as NextFunction
  return { req, res, next, captured }
}

const ORIGINAL_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  BYPASS_AUTH: process.env.BYPASS_AUTH,
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  process.env.NODE_ENV = ORIGINAL_ENV.NODE_ENV
  if (ORIGINAL_ENV.BYPASS_AUTH === undefined) {
    delete process.env.BYPASS_AUTH
  } else {
    process.env.BYPASS_AUTH = ORIGINAL_ENV.BYPASS_AUTH
  }
})

describe('requireAdmin', () => {
  it('skips the admin check entirely when BYPASS_AUTH=true outside production', async () => {
    process.env.NODE_ENV = 'test'
    process.env.BYPASS_AUTH = 'true'
    // Even an unauthenticated caller is let through in bypass mode.
    vi.mocked(getAuthWithBypass).mockReturnValue({ userId: null, isAuthenticated: false } as any)

    const { req, res, next } = makeReqRes()
    await requireAdmin(req, res, next)

    expect(next).toHaveBeenCalled()
    expect(isSuperAdmin).not.toHaveBeenCalled()
  })

  it('does not bypass in production even when BYPASS_AUTH=true', async () => {
    process.env.NODE_ENV = 'production'
    process.env.BYPASS_AUTH = 'true'
    vi.mocked(getAuthWithBypass).mockReturnValue({ userId: 'clerk_123', isAuthenticated: true } as any)
    vi.mocked(isSuperAdmin).mockResolvedValue(false)

    const { req, res, next, captured } = makeReqRes()
    await requireAdmin(req, res, next)

    // Bypass must not apply in production: the caller goes through the
    // admin check and is rejected as a non-admin.
    expect(next).not.toHaveBeenCalled()
    expect(captured.statusCode).toBe(403)
    expect(captured.body).toEqual({ success: false, error: 'Forbidden' })
  })

  it('does not bypass when BYPASS_AUTH is not exactly "true"', async () => {
    process.env.NODE_ENV = 'test'
    process.env.BYPASS_AUTH = 'false'
    vi.mocked(getAuthWithBypass).mockReturnValue({ userId: 'clerk_123', isAuthenticated: true } as any)
    vi.mocked(isSuperAdmin).mockResolvedValue(true)

    const { req, res, next } = makeReqRes()
    await requireAdmin(req, res, next)

    // The admin check ran (and passed) rather than being bypassed.
    expect(isSuperAdmin).toHaveBeenCalledWith('clerk_123')
    expect(next).toHaveBeenCalled()
  })

  it('returns 401 when the caller is not authenticated', async () => {
    process.env.NODE_ENV = 'test'
    delete process.env.BYPASS_AUTH
    vi.mocked(getAuthWithBypass).mockReturnValue({ userId: null, isAuthenticated: false } as any)

    const { req, res, next, captured } = makeReqRes()
    await requireAdmin(req, res, next)

    expect(next).not.toHaveBeenCalled()
    expect(isSuperAdmin).not.toHaveBeenCalled()
    expect(captured.statusCode).toBe(401)
    expect(captured.body).toEqual({ success: false, error: 'Unauthorized' })
  })

  it('returns 401 when authenticated but no userId is present', async () => {
    process.env.NODE_ENV = 'test'
    delete process.env.BYPASS_AUTH
    vi.mocked(getAuthWithBypass).mockReturnValue({ userId: null, isAuthenticated: true } as any)

    const { req, res, next, captured } = makeReqRes()
    await requireAdmin(req, res, next)

    expect(next).not.toHaveBeenCalled()
    expect(captured.statusCode).toBe(401)
    expect(captured.body).toEqual({ success: false, error: 'Unauthorized' })
  })

  it('returns 403 when the authenticated user is not a super admin', async () => {
    process.env.NODE_ENV = 'test'
    delete process.env.BYPASS_AUTH
    vi.mocked(getAuthWithBypass).mockReturnValue({ userId: 'clerk_123', isAuthenticated: true } as any)
    vi.mocked(isSuperAdmin).mockResolvedValue(false)

    const { req, res, next, captured } = makeReqRes()
    await requireAdmin(req, res, next)

    expect(next).not.toHaveBeenCalled()
    expect(isSuperAdmin).toHaveBeenCalledWith('clerk_123')
    expect(captured.statusCode).toBe(403)
    expect(captured.body).toEqual({ success: false, error: 'Forbidden' })
  })

  it('calls next() for an authenticated super admin', async () => {
    process.env.NODE_ENV = 'test'
    delete process.env.BYPASS_AUTH
    vi.mocked(getAuthWithBypass).mockReturnValue({ userId: 'clerk_123', isAuthenticated: true } as any)
    vi.mocked(isSuperAdmin).mockResolvedValue(true)

    const { req, res, next, captured } = makeReqRes()
    await requireAdmin(req, res, next)

    expect(next).toHaveBeenCalled()
    expect(captured.statusCode).toBeNull()
  })
})