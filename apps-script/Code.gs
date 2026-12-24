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

    const subject = 'Your Nexra.Ai ' + planName + ' access code';
    const plain = 'Hi ' + name + ',\n\nYour ' + planName + ' plan is ready. Paste this code into Nexra.Ai to unlock it:\n\n' + key + '\n\nThis code is active until ' + expiryText + '. You can recover your plan on the site using this email address.\n\nIf you did not make this purchase, reply to this email for help.';
    const html = '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#111"><div style="padding:26px 28px;background:#111;color:#fff;border-radius:16px 16px 0 0"><div style="font-size:12px;letter-spacing:2px">NEXRA.AI</div><h1 style="font-size:25px;margin:14px 0 0">Your plan is ready</h1></div><div style="padding:24px 28px;border:1px solid #e5e5e5;border-top:0;border-radius:0 0 16px 16px"><p>Hi ' + escape_(name) + ',</p><p>Your <strong>' + escape_(planName) + '</strong> plan is ready. Paste this code into Nexra.Ai to unlock it:</p><p style="padding:16px;background:#f4f4f2;border:1px solid #e4e4e0;border-radius:10px;font:600 16px monospace;word-break:break-all">' + escape_(key) + '</p><p>This code is active until <strong>' + escape_(expiryText) + '</strong>. You can recover your plan on the site using this email address.</p><p style="color:#666;font-size:13px">If you did not make this purchase, reply to this email for help.</p></div></div>';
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
