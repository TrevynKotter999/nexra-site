# Automated Nexra checkout

After Cloudflare Pages has the required settings, customers can pay through PayPal Checkout. PayPal returns the buyer to Nexra, where the server captures and verifies the payment, creates a signed access code, and saves the buyer's name, email, package, and code. A Google Apps Script mailer sends that code from the Google account that owns the script. The private admin page at /nexra-admin.html lists recent completed purchases.

## Current setup

The Google Apps Script mailer is deployed. Cloudflare Pages Preview has PayPal sandbox credentials, mailer settings, and the existing `nexra-plans` KV namespace bound as `PLANS_KV`. The `sandbox-checkout` branch is for preview builds. Production credentials and settings have not been switched to live PayPal.

## 1. Set up the Gmail sender

1. Sign in to Google as the Nexra Gmail account and create a project at script.google.com.
2. Add the contents of apps-script/Code.gs to the project.
3. In the Apps Script project settings, add a Script Property named NEXRA_SHARED_SECRET. Use a long random value and keep it private.
4. Deploy → New deployment → Web app. Set “Execute as” to yourself and access to “Anyone”. Authorize the script to send email. Copy the deployed URL ending in /exec; do not use a /dev test URL.
5. Keep the shared secret private. The web app is publicly reachable, but it sends only when the request includes this secret.

A personal Gmail account's Apps Script quota is currently 100 email recipients per day. Google can change quotas, and sending stops until the quota resets if it is reached. See Google's current quota table for details.

## 2. Set up PayPal

1. In PayPal Developer, create or choose a REST app for the Nexra seller account.
2. Use sandbox credentials first. Verify a test checkout for each plan and billing period on a Cloudflare Preview deployment. Switch the Production environment to live credentials only after those checks pass.

## 3. Configure Cloudflare Pages

In Workers & Pages → nexra-site → Settings → Variables and Secrets, add:

- PAYPAL_CLIENT_ID — PayPal REST app client ID.
- PAYPAL_CLIENT_SECRET — PayPal REST app secret. Store as a secret.
- PAYPAL_MODE — sandbox while testing, then live for real purchases.
- GMAIL_SCRIPT_URL — the deployed Apps Script URL ending in /exec.
- GMAIL_SCRIPT_SECRET — the same value as the Apps Script property NEXRA_SHARED_SECRET. Store as a secret.
- LICENSE_SECRET — the HMAC signing secret used for plan codes.
- ADMIN_PASSWORD — the password for the private admin page.

Bind the existing Workers KV namespace as PLANS_KV. The automatic flow needs it to track captured orders and allow customers to retrieve their plan by email. Preview settings take effect on the next Preview deployment. Set up Production separately with live PayPal credentials before accepting real payments.

## How checkout works

The flow uses PayPal's server-side create, approval, and capture steps. It verifies the captured USD price against Nexra's plan table before generating a code. The previous PayPal.me and manual code process remains available until all required Cloudflare settings are present.

After capture, the code is displayed to the customer and emailed to the PayPal account email. The admin page shows the buyer's name, email, package, payment amount, and code. If sending fails, the code remains visible and the purchase is marked as needing email attention.
