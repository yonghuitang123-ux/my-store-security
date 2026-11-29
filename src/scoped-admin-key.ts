/**
 * Scoped admin API keys for Medusa v2.
 *
 * Problem: a Medusa secret API key is all-or-nothing. Whoever holds it has the
 * full admin API: orders, customers, payouts, other API keys, admin users.
 * I wanted to give an AI agent (it manages affiliate creators for my store) a
 * key without handing it the whole store.
 *
 * This middleware sits in front of /admin/* and, for keys that have a policy:
 *   - always blocks account-level endpoints (API keys, admin users, invites),
 *     even for reads, so the key cannot mint itself a stronger key;
 *   - allows reads (GET/HEAD/OPTIONS) elsewhere;
 *   - allows writes only on the paths listed in the policy;
 *   - fails closed (503) if the key cannot be verified, so an error never turns
 *     a scoped key back into a full admin key.
 *
 * Keys are recognised exactly the way Medusa's own authenticate middleware does
 * (sk_ token in a Basic header, checked by the API Key module), so the guard does
 * not depend on middleware order. Admin sessions, bearer tokens and keys without
 * a policy are not affected. To cut the agent off entirely, revoke its key.
 */
import { Modules } from "@medusajs/framework/utils"
import { policyFor, scopedKeyDecision, secretTokenFrom, type Policy } from "./scoped-admin-key-policy"

export const scopedAdminKeyGuard = async (req: any, res: any, next: any) => {
  const token = secretTokenFrom(req.headers?.authorization)
  if (!token) return next()
  let policy: Policy | undefined
  try {
    const apiKey = await req.scope.resolve(Modules.API_KEY).authenticate(token)
    policy = apiKey ? policyFor(apiKey) : undefined
  } catch (error) {
    // Fail closed: letting this request through could treat a scoped key as a full admin key.
    console.error("[scoped-admin-key] api key check failed", error)
    return res.status(503).json({ type: "unexpected_state", message: "Could not verify the API key. Please retry." })
  }
  if (!policy) return next()
  const reason = scopedKeyDecision(policy, String(req.method || "GET"), String(req.path || ""))
  if (reason) return res.status(403).json({ type: "not_allowed", message: reason })
  next()
}
