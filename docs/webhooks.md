# Payment webhooks: verification, de-duplication and ordering

The store takes one-time payments and subscriptions through Stripe and PayPal.
The signed webhook, not the browser, is the source of truth for "the customer paid".

## 1. Verify before doing anything

- **Stripe:** `stripe.webhooks.constructEvent(rawBody, stripe-signature header, endpoint secret)`.
  Medusa parses JSON bodies by default, so the webhook routes are mounted with
  `bodyParser: { preserveRawBody: true }` (see `src/middlewares.example.ts`).
  A missing secret means "not configured", and the endpoint answers 503. It does not
  fall back to accepting unsigned events.
- **PayPal:** the raw body and the `paypal-transmission-*` and `paypal-cert-url` headers are sent to
  `POST /v1/notifications/verify-webhook-signature` together with the webhook id.
  Only `verification_status = SUCCESS` is processed.
- Rejections are logged without the payload.

## 2. De-duplicate events durably

Providers retry, and the same event can arrive several times or in parallel.
Each handler first takes a lease on the event id in a database table
(`provider + event id`, unique). A second copy waits or exits, and a crashed
handler's lease expires so a retry can finish the work. Side effects (creating
the order, sending email) happen only once.

## 3. Don't assume event order: a real bug I fixed

Stripe does not guarantee order. In one subscription purchase `invoice.paid`
arrived **before** `checkout.session.completed`. The invoice row was written with
no link to our subscription record, and the later event did not fill it in. The
customer was charged and the order was created, but the admin showed a blank
subscription, and a downstream job that reports purchases never saw it.

The fix has two parts:

```sql
-- invoice upsert: never overwrite an existing link with NULL
INSERT INTO subscription_invoice (stripe_invoice_id, subscription_id, status, ...)
VALUES ($1, $2, $3, ...)
ON CONFLICT (stripe_invoice_id) DO UPDATE SET
  subscription_id = COALESCE(subscription_invoice.subscription_id, EXCLUDED.subscription_id),
  status = EXCLUDED.status;
```

```sql
-- on checkout.session.completed: backfill invoices that arrived first
UPDATE subscription_invoice
   SET subscription_id = $1
 WHERE subscription_id IS NULL
   AND stripe_subscription_id = $2;
```

The broken row was repaired from a backup table first, and the downstream job then
processed it normally.

## 4. Watch for money without an order

Even with all of the above, I don't trust that every payment became an order.
`ops/payment-integrity-check.py` runs every 10 minutes and alerts when:

- a hosted checkout was paid but no order exists,
- a subscription invoice was paid but no order exists,
- an order is authorized but not captured,
- Stripe reports a session as paid while our attempt is still pending.

It is read-only, logs only counts (no customer data), and alerts on a phone only
for problems that involve money.
