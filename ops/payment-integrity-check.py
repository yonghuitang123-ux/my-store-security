#!/usr/bin/env python3
"""Read-only payment-to-order watchdog for a Medusa v2 store.

Run every 10 minutes (systemd timer or cron). Prints only counts, never customer data.
Exits non-zero and sends an alert when money arrived without an order.

Configuration (environment variables):
  PG_CONTAINER      docker container running Postgres (default: postgres)
  PG_USER, PG_DB    database user and name (default: medusa / medusa)
  STRIPE_KEY_FILE   file holding a restricted Stripe key with read access to Checkout Sessions
  ALERT_WEBHOOK     URL that receives a JSON alert (e.g. a chat or push service)
  STATE_FILE        where the last alert fingerprint is stored (default: ./.payment-alert-state.json)

The SQL below matches my schema (hosted_checkout_attempt, subscription_invoice);
adapt table and column names to yours.
"""
import json
import os
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

PG = os.environ.get("PG_CONTAINER", "postgres")
PG_USER = os.environ.get("PG_USER", "medusa")
PG_DB = os.environ.get("PG_DB", "medusa")
STATE = Path(os.environ.get("STATE_FILE", ".payment-alert-state.json"))


def query(sql: str) -> list:
    out = subprocess.run(["docker", "exec", "-i", PG, "psql", "-U", PG_USER, "-d", PG_DB, "-At"],
                         input=sql, text=True, capture_output=True, timeout=20, check=True).stdout.strip()
    return json.loads(out or "[]")


def stripe_payment_status(session_id: str, key: str) -> str:
    url = "https://api.stripe.com/v1/checkout/sessions/" + urllib.parse.quote(session_id)
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + key})
    with urllib.request.urlopen(req, timeout=12) as r:
        return json.load(r).get("payment_status", "unknown")


CHECKS = {
    # checkout attempts that got past payment but never produced an order
    "hosted_paid_without_order": """
        SELECT coalesce(json_agg(id), '[]'::json) FROM hosted_checkout_attempt
         WHERE medusa_order_id IS NULL AND status IN ('processing', 'order_error')
           AND updated_at < now() - interval '10 minutes';""",
    # paid subscription invoices that never produced an order
    # (zero-amount invoices, e.g. a skipped delivery or a trial, ship nothing and are ignored)
    "subscription_paid_without_order": """
        SELECT coalesce(json_agg(stripe_invoice_id), '[]'::json) FROM subscription_invoice
         WHERE status = 'paid' AND medusa_order_id IS NULL AND amount_paid > 0
           AND created_at < now() - interval '10 minutes';""",
    # orders whose payment was authorized but not fully captured after 30 minutes
    "authorized_uncaptured_order": """
        SELECT coalesce(json_agg(o.display_id), '[]'::json) FROM "order" o
         WHERE o.status <> 'canceled'
           AND o.created_at BETWEEN now() - interval '30 days' AND now() - interval '30 minutes'
           AND EXISTS (SELECT 1 FROM order_payment_collection opc
                         JOIN payment_collection pc ON pc.id = opc.payment_collection_id
                        WHERE opc.order_id = o.id AND opc.deleted_at IS NULL AND pc.deleted_at IS NULL
                          AND pc.status = 'authorized' AND pc.authorized_amount > pc.captured_amount);""",
}

MONEY = set(CHECKS) | {"stripe_paid_pending_without_order"}


def alert(problem: dict) -> None:
    fingerprint = json.dumps(problem, sort_keys=True)
    if STATE.exists() and STATE.read_text() == fingerprint:
        return  # same problem already reported
    url = os.environ.get("ALERT_WEBHOOK")
    if url:
        body = json.dumps({"title": "Payment without order", "counts": {k: len(v) for k, v in problem.items()}}).encode()
        urllib.request.urlopen(urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}), timeout=15)
    STATE.write_text(fingerprint)


def main() -> int:
    problem = {name: query(sql) for name, sql in CHECKS.items()}

    # pending attempts that Stripe already reports as paid (webhook lost or failed)
    problem["stripe_paid_pending_without_order"] = []
    key_file = os.environ.get("STRIPE_KEY_FILE")
    if key_file:
        key = Path(key_file).read_text().strip()
        pending = query("""SELECT coalesce(json_agg(stripe_session_id), '[]'::json) FROM (
                             SELECT stripe_session_id FROM hosted_checkout_attempt
                              WHERE medusa_order_id IS NULL AND status = 'pending' AND stripe_session_id IS NOT NULL
                                AND created_at BETWEEN now() - interval '7 days' AND now() - interval '15 minutes'
                              ORDER BY created_at DESC LIMIT 30) recent;""")
        for session_id in pending:
            if stripe_payment_status(session_id, key) == "paid":
                problem["stripe_paid_pending_without_order"].append(session_id)

    issues = {k: v for k, v in problem.items() if v and k in MONEY}
    print(json.dumps({"ok": not issues, "counts": {k: len(v) for k, v in problem.items()}}))
    if issues:
        alert(issues)
        return 1
    if STATE.exists():
        STATE.unlink()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # the watchdog itself failing must be visible
        print("payment watchdog unavailable: " + str(error), file=sys.stderr)
        sys.exit(2)
