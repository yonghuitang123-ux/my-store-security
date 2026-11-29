// Run (Node 22+): node --experimental-strip-types --test src/scoped-admin-key.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { AGENT_POLICY, policyFor, scopedKeyDecision, secretTokenFrom } from "./scoped-admin-key-policy.ts"

test("account endpoints are blocked even for reads", () => {
  for (const path of ["/admin/api-keys", "/admin/api-keys/apk_1/revoke", "/admin/users", "/admin/invites/x"]) {
    assert.notEqual(scopedKeyDecision(AGENT_POLICY, "GET", path), null, path)
    assert.notEqual(scopedKeyDecision(AGENT_POLICY, "POST", path), null, path)
  }
})

test("reads elsewhere are allowed", () => {
  assert.equal(scopedKeyDecision(AGENT_POLICY, "GET", "/admin/orders"), null)
  assert.equal(scopedKeyDecision(AGENT_POLICY, "head", "/admin/products/prod_1"), null)
})

test("writes only on allowed paths", () => {
  assert.equal(scopedKeyDecision(AGENT_POLICY, "POST", "/admin/affiliate/creators"), null)
  assert.equal(scopedKeyDecision(AGENT_POLICY, "PATCH", "/admin/affiliate/creators/cr_1"), null)
  assert.notEqual(scopedKeyDecision(AGENT_POLICY, "POST", "/admin/affiliate/payouts"), null)
  assert.notEqual(scopedKeyDecision(AGENT_POLICY, "DELETE", "/admin/orders/order_1"), null)
  // a prefix trick must not match
  assert.notEqual(scopedKeyDecision(AGENT_POLICY, "POST", "/admin/affiliate/creators-export-all"), null)
})

test("title matching applies only to secret keys", () => {
  assert.equal(policyFor({ id: "apk_1", title: "agent prod", type: "secret" }), AGENT_POLICY)
  assert.equal(policyFor({ id: "apk_2", title: "agent", type: "publishable" }), undefined)
  assert.equal(policyFor({ id: "apk_3", title: "owner laptop", type: "secret" }), undefined)
  assert.equal(policyFor(null), undefined)
})

test("token parsing matches Medusa's Basic header format", () => {
  const b64 = Buffer.from("sk_test123:").toString("base64")
  assert.equal(secretTokenFrom(`Basic ${b64}`), "sk_test123")
  assert.equal(secretTokenFrom("Basic sk_raw"), "sk_raw")
  assert.equal(secretTokenFrom("Bearer sk_test123"), null)
  assert.equal(secretTokenFrom(undefined), null)
})
