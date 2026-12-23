# Automated Nexra checkout

The site can use PayPal Orders v2 for checkout and Resend for transactional email. With the required Cloudflare settings in place, a successful purchase is captured on PayPal's return to the site, the buyer's PayPal name and email are recorded, a signed access code is created, the code is saved for plan lookup, and Resend emails the code to the buyer. The private admin page at /nexra-admin.html can show the latest purchases.

## Cloudflare Pages settings

Add these under Workers & Pages → nexra-site → Settings → Variables and Secrets:

- PAYPAL_CLIENT_ID — PayPal REST app client ID.
- PAYPAL_CLIENT_SECRET — PayPal REST app secret. Store as a secret.
- PAYPAL_MODE — sandbox while testing, then live for real purchases.
- RESEND_API_KEY — Resend sending API key. Store as a secret.
- NEXRA_FROM_EMAIL — verified sender, for example Nexra.Ai <codes@your-verified-domain>.
- LICENSE_SECRET — existing HMAC signing secret used by plan codes.
- ADMIN_PASSWORD — existing password for /nexra-admin.html.

Bind the existing Workers KV namespace as PLANS_KV. The automatic flow requires it so purchases can be safely recorded and customers can use the site's “Find my plan” feature.

## Provider setup

1. In PayPal Developer, create or choose a REST app for the Nexra seller account. Use sandbox credentials first. Copy its client ID and secret into the Cloudflare settings above.
2. In Resend, verify a sending domain and create an API key with sending access. Set the sender address to a mailbox on that verified domain.
3. Set the Cloudflare variables for the environment used by the Pages deployment. Verify a sandbox purchase of each plan and period before switching PAYPAL_MODE and the PayPal credentials to live.

The site keeps its existing PayPal.me and manual code flow available until the automatic checkout settings are complete. The automatic flow uses PayPal's server-side create, approval, and capture steps, then sends the email through Resend's API.

If Resend is unavailable after capture, the confirmation page still displays the code and the private admin page shows the purchase with an email status that needs attention.
