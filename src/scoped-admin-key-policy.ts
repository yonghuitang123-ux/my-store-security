/**
 * Pure policy logic for scoped admin API keys (no Medusa imports, unit-testable).
 * See scoped-admin-key.ts for the middleware and the reasoning.
 */

export type Policy = { name: string; write: RegExp[]; denyRead: RegExp[] }

const NO_ACCOUNT_SECRETS = [/^\/admin\/(api-keys|users|invites)(\/|$)/]

/** Example policy: creator management read/write, everything else (incl. money) read-only. */
export const AGENT_POLICY: Policy = {
  name: "agent",
  write: [/^\/admin\/affiliate\/creators(\/|$)/, /^\/admin\/affiliate\/applications(\/|$)/],
  denyRead: NO_ACCOUNT_SECRETS,
}

/** Policies by api_key id (fill in your own ids). */
export const POLICIES: Record<string, Policy> = {
  // apk_XXXXXXXXXXXXXXXXXXXXXXXXXX: AGENT_POLICY,
}

/**
 * Policies by key title: any secret key whose title starts with "agent".
 * Lets the owner rotate the key in the admin UI without a code change.
 * Only admins can create keys, so this cannot be abused from outside.
 */
const TITLE_POLICIES: Array<[RegExp, Policy]> = [[/^agent\b/i, AGENT_POLICY]]

export function policyFor(apiKey: { id?: string; title?: string | null; type?: string } | null | undefined): Policy | undefined {
  if (!apiKey?.id) return undefined
  if (POLICIES[apiKey.id]) return POLICIES[apiKey.id]
  if (apiKey.type && apiKey.type !== "secret") return undefined
  const title = String(apiKey.title ?? "").trim()
  return TITLE_POLICIES.find(([rule]) => rule.test(title))?.[1]
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

/** null = allow, otherwise the reason for a 403. */
export function scopedKeyDecision(policy: Policy, method: string, path: string): string | null {
  if (policy.denyRead.some((rule) => rule.test(path))) return "This API key cannot access account or key settings."
  if (READ_METHODS.has(method.toUpperCase())) return null
  if (policy.write.some((rule) => rule.test(path))) return null
  return "This API key is read-only outside its allowed paths."
}

/** Same parsing as Medusa's own authenticate middleware: an sk_ token in a Basic header. */
export function secretTokenFrom(header: unknown): string | null {
  if (typeof header !== "string") return null
  const [type, raw] = header.split(" ")
  if (!raw || type.toLowerCase() !== "basic") return null
  let token = raw.startsWith("sk_") ? raw : Buffer.from(raw, "base64").toString("utf-8")
  if (token.endsWith(":")) token = token.slice(0, -1)
  return token.startsWith("sk_") ? token : null
}
