# Order and email recovery

Paid checkout records use `orders/{KHL-...}` as the Kohleyed business ID.
`payment.razorpayOrderId` and `payment.razorpayPaymentId` are the provider
references. `pendingOrders/{KHL-...}` is retained as protected recovery
context after payment; customers cannot read or write either collection.

## Delivery state

`orders/{orderId}.emailDelivery` is independent of payment persistence:

- `PENDING` — the order is saved and awaits the scheduled delivery worker.
- `SENDING` — a worker has claimed the job. Do not automatically reclaim it.
- `SENT` — SMTP accepted the confirmation message.
- `FAILED` — the delivery attempt failed. The order records `attempts`,
  `lastAttemptAt`, a safe error message, and `lastFailure`. The most recent
  failure stays available after a successful resend.

The payment-recovery function runs every 15 minutes. It rechecks pending
Razorpay orders through the server-side API and processes only captured,
amount-matching INR payments. It also sends `PENDING` email jobs and retries
only `smtp_not_configured`, because that error proves no SMTP message was
submitted.

## Admin recovery

For a failed confirmation, an authenticated administrator can use Orders to:

1. Inspect the displayed safe delivery error.
2. Correct the customer email and save it.
3. Select **Resend confirmation**.

The resend transaction claims the existing paid order using the saved email
address. A concurrent request cannot claim an order in `SENDING` or `SENT`.
Resend only changes email delivery metadata.

## Gmail configuration and logs

Nodemailer's Gmail preset uses `smtp.gmail.com` on port 465 with implicit TLS.
Both `api` and `paymentRecovery` bind `GMAIL_USER` and `GMAIL_APP_PASSWORD`
from Secret Manager. Use the full Gmail address and an App Password created
for that account. `SMTP_HOST`, `SMTP_PORT`, and `SMTP_SECURE` are unused.
The authenticated Gmail address sends as Kohleyed, and optional
`SUPPORT_EMAIL` supplies the reply-to address.

In Google Cloud Logs Explorer for `kohleyed-a8060`, filter for
`resource.type="cloud_function"` and
`textPayload:"[Email] Order confirmation delivery failed"`. Match the order ID
and attempt timestamp. The log includes the Nodemailer code, SMTP command,
numeric and enhanced status, and any recognized provider diagnostic. Raw SMTP
replies can contain customer addresses and are omitted.

If Gmail rejects the bound credentials in an independent authentication
check, create a new App Password for `GMAIL_USER`, set a new
`GMAIL_APP_PASSWORD` secret version in `kohleyed-a8060`, and redeploy both
functions to bind it. Verify a resend on a paid test order using an inbox
you control. Confirm `SENT` in Orders and receipt of the Kohleyed confirmation
in the inbox.

Do not automatically retry an ambiguous SMTP failure or a stale `SENDING`
state: a provider may have accepted the message before the function stopped.
After confirming the intended recipient and delivery history, an administrator
may explicitly resend. Payment records and inventory must never be edited as
part of email recovery.
