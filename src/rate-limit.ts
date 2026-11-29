/**
 * In-process rate limiting and failed-login throttling for Medusa v2 routes.
 *
 * Why: public POST endpoints (checkout sessions, subscription checkout, billing
 * portal) had no limit at all. A script could open unlimited Stripe Checkout
 * sessions, each one writing a pending row and creating a Stripe object.
 *
 * Why not Redis: only one process serves HTTP (the worker opens no port), so an
 * in-memory counter is the whole truth. Counters reset on restart, which is fine:
 * the goal is to stop scripted bursts, not to enforce quotas.
 *
 * Client IP behind Cloudflare: use cf-connecting-ip. The chain is
 * Cloudflare -> reverse proxy -> Medusa, so x-forwarded-for holds a Cloudflare
 * edge address that can change on every request. My first version keyed on
 * x-forwarded-for and nine rapid requests landed in nine different buckets.
 *
 * Caveat: this limit is only as trustworthy as the entry point. If the origin is
 * reachable directly, a client can forge cf-connecting-ip. Restrict the origin
 * to Cloudflare's IP ranges (or use a tunnel) for the limit to hold.
 */

type Bucket = { count: number; resetAt: number }

const buckets = new Map<string, Bucket>()

/** Clean expired buckets once the map grows; timers are unreliable under reloads. */
const sweep = (now: number) => {
  if (buckets.size < 5000) return
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key)
  }
}

const header = (req: any, name: string): string => {
  const value = req.headers?.[name]
  return String(Array.isArray(value) ? value[0] : value ?? "").trim()
}

export const clientIp = (req: any): string => {
  const cloudflare = header(req, "cf-connecting-ip")
  if (cloudflare) return cloudflare
  const real = header(req, "x-real-ip")
  if (real) return real
  // No Cloudflare header means a direct hit on the origin: the first
  // x-forwarded-for entry is the peer the reverse proxy saw.
  const first = header(req, "x-forwarded-for").split(",")[0].trim()
  return first || req.ip || req.socket?.remoteAddress || "unknown"
}

const tooMany = (res: any, resetAt: number, now: number, message?: string) => {
  const retryAfter = Math.max(1, Math.ceil((resetAt - now) / 1000))
  res.setHeader("Retry-After", String(retryAfter))
  return res.status(429).json({ ok: false, error: "rate_limited", retry_after: retryAfter, ...(message ? { message } : {}) })
}

/**
 * Fixed-window limit per client IP.
 * @param name     bucket namespace; give each endpoint its own so they don't share a budget
 * @param max      requests allowed per window
 * @param windowMs window length in milliseconds
 */
export const rateLimit = (name: string, max: number, windowMs: number) =>
  (req: any, res: any, next: any) => {
    const now = Date.now()
    sweep(now)
    const key = name + ":" + clientIp(req)
    const bucket = buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs })
      return next()
    }
    if (bucket.count >= max) return tooMany(res, bucket.resetAt, now)
    bucket.count += 1
    next()
  }

/**
 * Brute-force protection for login endpoints.
 * Every attempt is counted when the request arrives (so parallel bursts are
 * caught too) and refunded when the response succeeds (status < 400). Only
 * failures accumulate, so normal logins never hit the limit.
 */
export const loginEmailKey = (req: any): string =>
  String(req.body?.email ?? "").trim().toLowerCase().slice(0, 200) || "ip:" + clientIp(req)

export const loginIpKey = (req: any): string => clientIp(req)

export const failedLoginLimit = (name: string, max: number, windowMs: number, keyOf: (req: any) => string) =>
  (req: any, res: any, next: any) => {
    const now = Date.now()
    sweep(now)
    const key = name + ":" + keyOf(req)
    let bucket = buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs }
      buckets.set(key, bucket)
    }
    if (bucket.count >= max) return tooMany(res, bucket.resetAt, now, "Too many failed login attempts. Please try again later.")
    bucket.count += 1
    const counted = bucket
    res.once("finish", () => {
      if (res.statusCode < 400 && counted.count > 0) counted.count -= 1
    })
    next()
  }
