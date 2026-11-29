// Example wiring in a Medusa v2 project: src/api/middlewares.ts
import { authenticate, defineMiddlewares } from "@medusajs/framework/http"
import { scopedAdminKeyGuard } from "./scoped-admin-key"
import { failedLoginLimit, loginEmailKey, loginIpKey, rateLimit } from "./rate-limit"

export default defineMiddlewares({
  routes: [
    // Scoped admin keys: runs before every admin route.
    { matcher: "/admin/*", middlewares: [scopedAdminKeyGuard] },

    // Brute-force protection: admin login by IP and by email, customer login by email
    // (customer logins arrive through the storefront server, so the IP is always the same).
    { matcher: "/auth/user/emailpass", method: "POST", middlewares: [
      failedLoginLimit("admin-login-ip", 10, 15 * 60_000, loginIpKey),
      failedLoginLimit("admin-login-email", 10, 15 * 60_000, loginEmailKey),
    ] },
    { matcher: "/auth/customer/emailpass", method: "POST", middlewares: [failedLoginLimit("customer-login-email", 10, 15 * 60_000, loginEmailKey)] },

    // Password reset requests.
    { matcher: "/auth/customer/emailpass/reset-password", method: "POST", middlewares: [rateLimit("customer-reset", 8, 10 * 60_000)] },
    { matcher: "/auth/user/emailpass/reset-password", method: "POST", middlewares: [rateLimit("admin-reset", 5, 10 * 60_000)] },

    // Public endpoints that create objects at the payment provider.
    { matcher: "/store/hosted-checkout", method: "POST", middlewares: [rateLimit("hosted-checkout", 10, 10 * 60_000)] },
    { matcher: "/store/subscriptions/checkout", method: "POST", middlewares: [
      rateLimit("sub-checkout", 6, 10 * 60_000),
      authenticate("customer", ["session", "bearer"], { allowUnauthenticated: true }),
    ] },

    // Webhooks need the raw body for signature verification.
    { matcher: "/hooks/stripe-subscriptions", method: "POST", bodyParser: { preserveRawBody: true } },
    { matcher: "/hooks/paypal-subscriptions", method: "POST", bodyParser: { preserveRawBody: true } },
  ],
})
