# my-store-security

Maintained by Yonghui Tang, owner of ViralMomentum LLC, which runs
[dogevera.com](https://dogevera.com) and [claylune.com](https://claylune.com)
(the operator is named in each site's [terms](https://dogevera.com/content/terms-of-use)).

How I secure the online store I run myself: a [Medusa v2](https://medusajs.com)
backend, Next.js storefronts, Postgres in Docker and Caddy behind Cloudflare, with Stripe
and PayPal payments on a single VPS.

This is a record of my own setup, not a library. The code is copied from production
with keys, hosts and internal ids removed. Each piece answers a specific risk I ran
into while running the store, where several AI coding agents and an AI operations
assistant also work on the system.

## Quick verification

This repository contains selected, sanitized examples from security work on a store I own and operate. It is a record of actual problems and controls, **not** the full production source tree or a ready-to-install security package.

To reproduce the checks that have public automated tests, use **Node.js 22+**:

```bash
node --experimental-strip-types --test src/scoped-admin-key.test.ts
```

The tests exercise the standalone [admin-key policy](src/scoped-admin-key-policy.ts): account endpoint restrictions, read/write boundaries, key-title selection and token parsing. [GitHub Actions](.github/workflows/security-tests.yml) runs the same tests on pushes and pull requests. This is a **unit test of the example policy**, not a full end-to-end security assessment of Medusa.

Other reviewable material:

- [Payment webhook case study](docs/webhooks.md): signed events, deduplication, and an actual out-of-order invoice event I fixed.
- [Rate-limit example](src/rate-limit.ts): in-process throttling and the trust boundary around Cloudflare-provided client IPs.
- [Read-only payment watchdog](ops/payment-integrity-check.py): example checks for payments without matching orders.
- [Deployment guard](ops/predeploy-guard.mjs): source-level invariants checked before a deploy; this does not prove the runtime security properties of a deployed application.

**Scope and limitations:** The examples have production-specific keys, hostnames and identifiers removed. Some paths and policy settings are illustrative and must be adapted before reuse. A single-process in-memory rate limiter is not a distributed rate limit, the client-IP header must come through a trusted ingress, and pattern-based checks cannot replace behavioral testing. Production deployment details and customer data are intentionally not published.

## Threat model

| Risk | What could go wrong | Control |
|---|---|---|
| Over-privileged automation | An AI assistant holding a Medusa secret key has the whole admin API, including other keys and admin users | [Scoped admin keys](#1-scoped-admin-api-keys) |
| Credential stuffing / brute force | Unlimited admin or customer login attempts | [Failed-login throttling](#2-rate-limiting-and-login-throttling) |
| Abuse of public payment endpoints | A script opens thousands of Checkout sessions | [Rate limiting](#2-rate-limiting-and-login-throttling) |
| Forged or replayed payment events | Fake "paid" webhooks, or duplicates creating double orders | [Webhook verification and de-duplication](#3-payment-webhooks) |
| Silent money loss | A customer pays but no order is created | [Payment integrity watchdog](#4-payment-integrity-watchdog) |
| Concurrent changes by several agents | Two deploys at once, or one agent shipping a stale build over another's work | [Locked, audited deploys](#5-locked-and-audited-deploys) |
| Silent security regressions | A refactor drops a CSP directive or a consent check and nothing errors | [Pre-deploy guard](#6-pre-deploy-invariant-guard) |
| SSH password guessing | Password logins left enabled by a stray config file | [Key-only SSH](#7-key-only-ssh) |
| Ransomware / server loss | Backups that live on (or are deletable from) the server | [Pull-based off-site backups](#8-pull-based-off-site-backups) |

## 1. Scoped admin API keys

`src/scoped-admin-key.ts`, `src/scoped-admin-key-policy.ts`, tests in `src/scoped-admin-key.test.ts`

Medusa secret keys are all-or-nothing. This middleware runs before `/admin/*` and,
for keys with a policy, blocks account endpoints (API keys, users, invites) even
for reads, allows reads elsewhere, allows writes only on listed paths, and
**fails closed** with a 503 if the key check errors. My AI assistant can manage affiliate
creators but can only read orders, payouts and settings, and cannot create itself
a better key.

```
node --experimental-strip-types --test src/scoped-admin-key.test.ts
```

## 2. Rate limiting and login throttling

`src/rate-limit.ts`, wiring in `src/middlewares.example.ts`

- A fixed-window limiter per client IP on public POST endpoints that create objects
  at the payment provider.
- Failed-login throttling: every attempt is counted on arrival (so parallel
  bursts are caught too) and refunded on success, so only failures accumulate.
  Admin logins are limited per IP and per email. Customer logins are limited per
  email, because they arrive through the storefront server's IP.
- Behind Cloudflare the real client IP is `cf-connecting-ip`. My first version keyed
  on `x-forwarded-for` and nine rapid requests landed in nine buckets (one per
  Cloudflare edge). The limit is only as strong as the entry point: the origin
  should accept traffic from Cloudflare only.

## 3. Payment webhooks

[`docs/webhooks.md`](docs/webhooks.md)

Signature verification (Stripe `constructEvent` on the raw body, PayPal
`verify-webhook-signature`), durable de-duplication by event id, and a real
ordering bug I fixed: `invoice.paid` arriving before `checkout.session.completed`.

## 4. Payment integrity watchdog

`ops/payment-integrity-check.py`, run every 10 minutes by a systemd timer.

This is a read-only check that money and orders agree. It flags paid checkouts or invoices
with no order, authorized-but-uncaptured payments, and pending attempts that the
provider reports as paid. It logs counts only, never customer data, and pages a phone
only when money is involved.

## 5. Locked and audited deploys

`ops/deploy.sh`

`flock` serialises deploys. Every deploy builds from the current source, so no
agent can ship a stale image over another's edits. For storefront deploys, Docker Compose waits for health checks
before releasing the lock. The script prunes old images under the lock and appends
every attempt, including rejections, to an audit log.

## 6. Pre-deploy invariant guard

`ops/predeploy-guard.mjs`

Some breakages are silent: the page works, but a header or a consent check is
gone. Invariants are checked by machine before every storefront deploy, and a
violation blocks it.

## 7. Key-only SSH

`ops/sshd/00-hardening.conf`

The file name matters: OpenSSH keeps the first value it reads, in alphabetical order.
My original `99-` file was silently overridden by a later drop-in that re-enabled
password login. Always verify with `sshd -T`.

## 8. Pull-based off-site backups

`ops/pull-db-backup.ps1`

A Windows PC pulls the newest database dump every day. The server has no
credentials for the PC, so a compromised server cannot delete or encrypt the
copies. Each dump is size-checked and integrity-checked (`gzip -t`) before it is
kept, and the newest 14 are retained.

## Notes

- Everything here protects infrastructure I own and operate.
- Paths, table names and policies match my setup.
