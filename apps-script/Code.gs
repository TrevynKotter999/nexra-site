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
      Max: { month: '$29.99', year: '$349.88' }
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
    const plain = 'Hi ' + name + ',\n\nYour ' + planName + ' plan is ready. Paste this code into Nexra to unlock it:\n\n' + key + '\n\nPlan: ' + planName + ' (' + (period === 'year' ? 'Annual' : 'Monthly') + ')\nActive until: ' + expiryText + '\n\nUnlock here: https://nexra-site-628.pages.dev/#pricing\nYou can also recover your plan anytime using this email address.\n\nIf you did not make this purchase, reply to this email for help.';
    const brandLink = '<a href="https://nexra-site-628.pages.dev/" style="color:inherit;text-decoration:none">Nexra&#8203;.Ai</a>';
    const html =
      '<div style="margin:0;padding:36px 16px;background:#f5f5f3;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Inter,Arial,sans-serif;color:#0a0a0a">' +
        '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e0;border-radius:20px;overflow:hidden;box-shadow:0 18px 44px rgba(0,0,0,0.06)">' +
          '<tr><td style="padding:34px 36px 30px;background:#0a0a0a;color:#ffffff">' +
            '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>' +
              '<td style="font-size:12px;font-weight:800;letter-spacing:3.2px;color:#ffffff"><a href="https://nexra-site-628.pages.dev/" style="color:#ffffff;text-decoration:none">NEXRA&#8203;.AI</a></td>' +
              '<td align="right"><span style="display:inline-block;padding:4px 11px;border:1px solid rgba(255,255,255,0.22);border-radius:999px;font-size:10px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#d8d8d4">' + escape_(planName) + ' Plan</span></td>' +
            '</tr></table>' +
            '<h1 style="margin:22px 0 6px;font-size:28px;line-height:1.15;font-weight:800;letter-spacing:-0.6px;color:#ffffff">Your access is ready.</h1>' +
            '<p style="margin:0;font-size:14px;line-height:1.6;color:#a8a8a2">Welcome to ' + brandLink + ' &mdash; turn your streams into vertical clips.</p>' +
          '</td></tr>' +
          '<tr><td style="padding:32px 36px 34px">' +
            '<p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#111111">Hi ' + escape_(name) + ',</p>' +
            '<p style="margin:0 0 22px;font-size:15px;line-height:1.65;color:#444440">Thank you for upgrading to <strong style="color:#0a0a0a">' + escape_(planName) + '</strong>. Copy your personal license key below and paste it under <strong>Pricing &rarr; Unlock</strong> on ' + brandLink + '.</p>' +
            '<div style="padding:18px 20px;background:#fafaf8;border:1px solid #deded9;border-radius:14px;margin:0 0 24px">' +
              '<div style="font-size:10px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;color:#777772;margin:0 0 8px">Your License Key</div>' +
              '<div style="font-family:\'SFMono-Regular\',Consolas,\'Liberation Mono\',Menlo,monospace;font-size:14px;font-weight:700;line-height:1.5;color:#0a0a0a;word-break:break-all">' + escape_(key) + '</div>' +
            '</div>' +
            '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-top:1px solid #ecece8;border-bottom:1px solid #ecece8;margin:0 0 26px">' +
              '<tr><td style="padding:11px 0;font-size:13px;color:#777772">Plan</td><td align="right" style="padding:11px 0;font-size:13px;font-weight:700;color:#0a0a0a">' + escape_(planName) + ' (' + (period === 'year' ? 'Annual' : 'Monthly') + ')</td></tr>' +
              '<tr><td style="padding:11px 0;border-top:1px solid #f2f2ee;font-size:13px;color:#777772">Amount</td><td align="right" style="padding:11px 0;border-top:1px solid #f2f2ee;font-size:13px;font-weight:700;color:#0a0a0a">' + escape_(amount) + ' USD</td></tr>' +
              '<tr><td style="padding:11px 0;border-top:1px solid #f2f2ee;font-size:13px;color:#777772">Active Until</td><td align="right" style="padding:11px 0;border-top:1px solid #f2f2ee;font-size:13px;font-weight:700;color:#0a0a0a">' + escape_(expiryText) + '</td></tr>' +
            '</table>' +
            '<a href="https://nexra-site-628.pages.dev/#pricing" style="display:inline-block;padding:13px 24px;background:#0a0a0a;color:#ffffff;text-decoration:none;border-radius:999px;font-size:14px;font-weight:700;letter-spacing:-0.1px">Unlock Nexra &rarr;</a>' +
            '<p style="margin:24px 0 0;font-size:12.5px;line-height:1.65;color:#777772">You can also restore your plan on any device anytime using <strong>Find my plan</strong> with this email address. Reply to this email if you need anything.</p>' +
          '</td></tr>' +
        '</table>' +
        '<p style="max-width:560px;margin:16px auto 0;text-align:center;font-size:11px;letter-spacing:0.6px;color:#8a8a85">NEXRA&#8203;.AI &bull; PRIVATE, BROWSER-BASED CLIPPING</p>' +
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
