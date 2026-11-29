#!/usr/bin/env node
/**
 * Pre-deploy invariant guard for a Next.js storefront.
 *
 * Usage: node predeploy-guard.mjs <storefront root>   (exit 1 on any ERROR)
 * Read-only, offline, runs in under a second. deploy.sh refuses to ship when it fails.
 *
 * Why: several AI agents edit the same storefront. Some breakages are silent:
 * the page works, nothing errors, but a security header is gone or a consent
 * check was refactored away. A code comment does not stop the next agent, so
 * these invariants are machine-checked and a violation blocks the deploy.
 * To change an invariant on purpose, change the expectation here and say why
 * in the deploy log.
 *
 * My production version checks the store's tracking and consent invariants (consent
 * keys, the CSP allow-list for tag domains, conversion tags on the order page).
 * The checks below show the same pattern for security headers and secrets; the file
 * paths are illustrative, so point them at your own codebase.
 */
import fs from "node:fs"
import path from "node:path"

const root = path.resolve(process.argv[2] || process.cwd())
const errors = []

const read = (rel) => {
  const file = path.join(root, rel)
  if (!fs.existsSync(file)) { errors.push(`missing file: ${rel}`); return null }
  return fs.readFileSync(file, "utf8")
}

/** Require a pattern in a file and explain what breaks without it. */
const mustContain = (rel, pattern, consequence) => {
  const text = read(rel)
  if (text === null) return
  const ok = pattern instanceof RegExp ? pattern.test(text) : text.includes(pattern)
  if (!ok) errors.push(`${rel} lacks ${pattern}\n      consequence: ${consequence}`)
}

/** Forbid a pattern in every file under a directory. */
const mustNotContain = (dir, pattern, consequence) => {
  const walk = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "node_modules" ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]) : []
  for (const file of walk(path.join(root, dir)).filter((f) => /\.(t|j)sx?$/.test(f))) {
    if (pattern.test(fs.readFileSync(file, "utf8"))) errors.push(`${path.relative(root, file)} contains ${pattern}\n      consequence: ${consequence}`)
  }
}

// --- Content Security Policy -------------------------------------------------
mustContain("src/middleware.ts", /Content-Security-Policy/, "pages ship without a CSP")
mustContain("src/middleware.ts", /'nonce-/, "inline scripts would need 'unsafe-inline' without per-request nonces")
mustContain("src/middleware.ts", /object-src 'none'/, "plugins/objects could be injected")
mustContain("src/middleware.ts", /frame-ancestors 'self'/, "the store could be framed (clickjacking)")
mustContain("src/middleware.ts", /Strict-Transport-Security|strict-transport-security/i, "HSTS header dropped")

// --- Consent gate before marketing tags --------------------------------------
mustContain("src/lib/consent.ts", /export function hasMarketingConsent/, "marketing tags could load without consent")

// --- Secrets never reach the client bundle ----------------------------------
mustNotContain("src", /process\.env\.(STRIPE_SECRET|STRIPE_API_KEY|PAYPAL_CLIENT_SECRET|MEDUSA_ADMIN)/,
  "a server secret referenced in client-reachable code")
mustNotContain("src", /\bsk_live_[A-Za-z0-9]+/, "a live Stripe secret key is hard-coded")

if (errors.length) {
  console.error("predeploy-guard: " + errors.length + " ERROR(s)\n  - " + errors.join("\n  - "))
  process.exit(1)
}
console.log("predeploy-guard: all invariants hold")
