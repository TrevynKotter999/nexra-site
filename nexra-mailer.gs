/**
 * Nexra.Ai mailer — Google Apps Script Web App.
 *
 * Sends two kinds of email for the Nexra site's Cloudflare Pages Functions:
 *  1. Purchase/license-key emails (functions/api/checkout.js, functions/api/admin.js)
 *  2. Account emails: verification + password reset (functions/api/_lib/auth.js)
 *
 * SETUP
 * 1. Go to https://script.google.com, create a new project, paste this file in
 *    (replacing the default Code.gs content).
 * 2. Project Settings (gear icon) > Script Properties > add a property:
 *      MAILER_SECRET = <the same value as your GMAIL_SCRIPT_SECRET Cloudflare secret>
 *    (If you already have a different secret in Cloudflare and don't want to change it,
 *    just use that same value here instead.)
 * 3. Deploy > New deployment > type "Web app".
 *      - Execute as: Me
 *      - Who has access: Anyone
 *    Click Deploy, authorize it with your Google account, and copy the Web app URL.
 * 4. That URL is your GMAIL_SCRIPT_URL Cloudflare secret. If you already had a working
 *    GMAIL_SCRIPT_URL/GMAIL_SCRIPT_SECRET from before, you can reuse the exact same values —
 *    just replace this project's code at that same deployment (Deploy > Manage deployments >
 *    Edit > select the existing deployment > Deploy) so the URL doesn't change.
 * 5. Send yourself a test account email (e.g. sign up on the dev site) and check it arrives.
 */

function doPost(e) {
  var out;
  try {
    var body = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('MAILER_SECRET');
    if (!secret || body.token !== secret) {
      out = { ok: false, error: 'Unauthorized' };
    } else if (body.kind === 'account') {
      out = sendAccountEmail(body);
    } else {
      out = sendPurchaseEmail(body);
    }
  } catch (err) {
    out = { ok: false, error: String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function sendAccountEmail(body) {
  var to = String(body.to || body.email || '').trim();
  if (!to) return { ok: false, error: 'Missing recipient' };
  var subject = String(body.subject || 'Nexra.Ai') ;
  var text = String(body.text || body.body || '');
  MailApp.sendEmail({ to: to, subject: subject, body: text });
  return { ok: true };
}

function sendPurchaseEmail(body) {
  var to = String(body.email || '').trim();
  if (!to) return { ok: false, error: 'Missing recipient' };
  var name = body.name || 'there';
  var planName = body.planName || 'Nexra';
  var period = body.period === 'year' ? 'yearly' : 'monthly';
  var key = body.key || '';
  var expiresDate = body.expires ? new Date(Number(body.expires)) : null;
  var expiresText = expiresDate ? Utilities.formatDate(expiresDate, 'America/New_York', 'MMMM d, yyyy') : 'your next renewal';

  var subject = 'Your Nexra.Ai ' + planName + ' plan is ready';
  var text =
    'Hi ' + name + ',\n\n' +
    'Thanks for subscribing to Nexra.Ai ' + planName + ' (' + period + ').\n\n' +
    'Your unlock code:\n' + key + '\n\n' +
    'Enter this code on the Nexra.Ai site (under "Already paid? Enter your code") to activate your plan.\n' +
    'Your plan is active until ' + expiresText + '.\n\n' +
    (body.orderId ? ('Order reference: ' + body.orderId + '\n\n') : '') +
    'If you have any questions, just reply to this email.\n\n' +
    '— Nexra.Ai';

  MailApp.sendEmail({ to: to, subject: subject, body: text });
  return { ok: true };
}
