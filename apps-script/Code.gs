function doPost(e) {
  try {
    const request = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const secret = PropertiesService.getScriptProperties().getProperty('NEXRA_SHARED_SECRET');
    if (!secret || request.token !== secret) return json_({ ok: false, error: 'unauthorized' });

    const email = String(request.email || '').trim().toLowerCase();
    const orderId = String(request.orderId || '').trim();
    const name = String(request.name || 'there').trim().slice(0, 120);
    const planName = String(request.planName || '').trim();
    const period = String(request.period || '').trim();
    const key = String(request.key || '').trim();
    const expires = Number(request.expires);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
        !/^[A-Za-z0-9-]{8,64}$/.test(orderId) ||
        !['Base', 'Pro', 'Max'].includes(planName) ||
        !['month', 'year'].includes(period) ||
        !/^(base|pro|max)\.\d+\.[0-9a-f]{64}$/.test(key) ||
        !Number.isFinite(expires)) {
      return json_({ ok: false, error: 'invalid_request' });
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sentKey = 'sent_' + orderId;
      const props = PropertiesService.getScriptProperties();
      if (props.getProperty(sentKey) === key) return json_({ ok: true, alreadySent: true });
      if (MailApp.getRemainingDailyQuota() < 2) return json_({ ok: false, error: 'daily_quota_reached' });

    const expiryText = Utilities.formatDate(new Date(expires), 'Etc/UTC', 'MMMM d, yyyy');
    const amounts = {
      Base: { month: '$10.99', year: '$121.88' },
      Pro: { month: '$20.99', year: '$241.88' },
      Max: { month: '$39.99', year: '$439.88' }
    };
    const amount = amounts[planName][period];
    const ownerSubject = 'NEXRA ORDER CONFIRMED | ' + planName + ' | ' + period;
    const ownerBody = 'A Nexra purchase was confirmed manually in PayPal and a code was issued.\\n\\n' +
      'Customer: ' + name + '\\n' +
      'Customer email: ' + email + '\\n' +
      'Plan: ' + planName + '\\n' +
      'Payment period: ' + period + '\\n' +
      'Amount: ' + amount + ' USD\\n' +
      'Order reference: ' + orderId + '\\n' +
      'Code expires: ' + expiryText + '\\n\\n' +
      'The customer access code was sent in a separate email.';
    MailApp.sendEmail({
      to: 'nexraclipping.ai@gmail.com',
      subject: ownerSubject,
      body: ownerBody,
      name: 'Nexra Orders',
      replyTo: 'nexraclipping.ai@gmail.com'
    });

    const subject = 'Your Nexra ' + planName + ' access code';
    const plain = 'Hi ' + name + ',\n\nThanks for upgrading to Nexra (' + planName + ', ' + (period === 'year' ? 'Annual' : 'Monthly') + ').\n\nHere is your access code (active until ' + expiryText + '):\n' + key + '\n\nPaste it under Pricing -> Enter code on https://nexraclips.pages.dev/#unlockBox to unlock your plan.\nYou can also restore your plan anytime using Find my plan with this email.\n\nJust reply to this email if you need any help!\n- Nexra';
    const html =
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#111">' +
        '<p>Hi ' + escape_(name) + ',</p>' +
        '<p>Thanks for upgrading to <strong>Nexra (' + escape_(planName) + ', ' + (period === 'year' ? 'Annual' : 'Monthly') + ')</strong>.</p>' +
        '<p>Here is your access code (active until ' + escape_(expiryText) + '):</p>' +
        '<p style="font-family:Consolas,monospace;font-size:14px;background:#f5f5f3;padding:10px 12px;border-radius:6px;word-break:break-all">' + escape_(key) + '</p>' +
        '<p>Paste it under <strong>Pricing &rarr; Enter code</strong> on <a href="https://nexraclips.pages.dev/#unlockBox">nexraclips.pages.dev</a> to unlock your plan. You can also restore your plan anytime using <strong>Find my plan</strong> with this email.</p>' +
        '<p>Just reply to this email if you need any help!<br>&mdash; Nexra</p>' +
      '</div>';
    MailApp.sendEmail({
      to: email,
      subject: subject,
      body: plain,
      htmlBody: html,
      name: 'Nexra.Ai',
      replyTo: 'nexraclipping.ai@gmail.com'
    });
    props.setProperty(sentKey, key);
    return json_({ ok: true });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, error: 'send_failed' });
  }
}

function escape_(value) {
  return String(value).replace(/[&<>"']/g, function (ch) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
