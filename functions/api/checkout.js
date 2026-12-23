const PLANS = {
  base: { name: 'Base', month: '10.99', year: '121.88' },
  pro: { name: 'Pro', month: '20.99', year: '241.88' },
  max: { name: 'Max', month: '29.99', year: '349.88' }
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const ready = env => !!(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET && ['sandbox', 'live'].includes(env.PAYPAL_MODE) && env.LICENSE_SECRET && env.PLANS_KV && env.RESEND_API_KEY && env.NEXRA_FROM_EMAIL);
const baseUrl = env => env.PAYPAL_MODE === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

async function token(env) {
  const auth = btoa(env.PAYPAL_CLIENT_ID + ':' + env.PAYPAL_CLIENT_SECRET);
  const response = await fetch(baseUrl(env) + '/v1/oauth2/token', {
    method: 'POST',
    headers: { authorization: 'Basic ' + auth, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials'
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new Error('PayPal authentication failed.');
  return data.access_token;
}

async function paypal(env, accessToken, path, init = {}) {
  const response = await fetch(baseUrl(env) + path, {
    ...init,
    headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json', ...(init.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('PayPal could not complete the checkout request.');
  return data;
}

function getOrderPlan(order) {
  const custom = order.purchase_units?.[0]?.custom_id || '';
  const match = custom.match(/^nexra:(base|pro|max):(month|year)$/);
  if (!match) return null;
  const [, plan, period] = match;
  const expected = PLANS[plan][period];
  const amount = order.purchase_units?.[0]?.amount;
  if (!amount || amount.currency_code !== 'USD' || amount.value !== expected) return null;
  return { plan, period, amount: expected, name: PLANS[plan].name, days: period === 'year' ? 365 : 30 };
}

async function sign(text, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(text));
  return [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

async function sendCode(env, record) {
  const name = record.name || 'there';
  const safeName = escapeHtml(name);
  const safePlan = escapeHtml(record.planName);
  const safeKey = escapeHtml(record.key);
  const safeExpiry = escapeHtml(new Date(record.expires).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }));
  const html = '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#111"><div style="padding:26px 28px;background:#111;color:#fff;border-radius:16px 16px 0 0"><div style="font-size:12px;letter-spacing:2px">NEXRA.AI</div><h1 style="font-size:25px;margin:14px 0 0">Your plan is ready</h1></div><div style="padding:24px 28px;border:1px solid #e5e5e5;border-top:0;border-radius:0 0 16px 16px"><p>Hi ' + safeName + ',</p><p>Your <strong>' + safePlan + '</strong> plan is active. Paste this code into Nexra.Ai to unlock it:</p><p style="padding:16px;background:#f4f4f2;border:1px solid #e4e4e0;border-radius:10px;font:600 16px monospace;word-break:break-all">' + safeKey + '</p><p>This code is active until <strong>' + safeExpiry + '</strong>. You can also recover your plan on the site with this email address.</p><p style="color:#666;font-size:13px">If you did not make this purchase, reply to this email for help.</p></div></div>';
  const text = 'Hi ' + name + ',\n\nYour ' + record.planName + ' plan is active. Paste this code into Nexra.Ai to unlock it:\n\n' + record.key + '\n\nThis code is active until ' + new Date(record.expires).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }) + '.\n';
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json', 'Idempotency-Key': 'nexra-purchase-' + record.orderId },
    body: JSON.stringify({ from: env.NEXRA_FROM_EMAIL, to: [record.email], subject: 'Your Nexra.Ai ' + record.planName + ' access code', html, text })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('Email delivery failed.');
  return data.id || true;
}

async function captureOrder(env, orderId) {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(orderId)) return json({ error: 'Invalid PayPal order.' }, 400);
  const accessToken = await token(env);
  let order = await paypal(env, accessToken, '/v2/checkout/orders/' + encodeURIComponent(orderId));
  if (order.status === 'APPROVED') {
    try {
      order = await paypal(env, accessToken, '/v2/checkout/orders/' + encodeURIComponent(orderId) + '/capture', {
        method: 'POST',
        headers: { 'PayPal-Request-Id': 'nexra-capture-' + orderId },
        body: '{}'
      });
    } catch {
      order = await paypal(env, accessToken, '/v2/checkout/orders/' + encodeURIComponent(orderId));
    }
  }
  if (order.status !== 'COMPLETED') return json({ error: 'PayPal has not completed this payment.' }, 409);
  const planInfo = getOrderPlan(order);
  if (!planInfo) return json({ error: 'The order details did not match a Nexra plan.' }, 400);
  const capture = order.purchase_units?.[0]?.payments?.captures?.find(item => item.status === 'COMPLETED');
  if (!capture || capture.amount?.currency_code !== 'USD' || capture.amount?.value !== planInfo.amount) {
    return json({ error: 'The captured payment could not be verified.' }, 400);
  }
  const payer = order.payer || order.payment_source?.paypal || {};
  const email = String(payer.email_address || '').trim().toLowerCase();
  if (!email || !email.includes('@')) return json({ error: 'PayPal did not provide a buyer email. Please contact Nexra support.' }, 400);
  const name = [payer.name?.given_name, payer.name?.surname].filter(Boolean).join(' ').trim() || 'Nexra customer';
  const purchaseKey = 'purchase:' + orderId;
  let record = await env.PLANS_KV.get(purchaseKey, 'json');
  if (!record) {
    const paidAt = Date.parse(capture.create_time || order.update_time || new Date().toISOString());
    const expiry = (Number.isFinite(paidAt) ? paidAt : Date.now()) + planInfo.days * 86400000;
    const key = planInfo.plan + '.' + expiry + '.' + await sign(planInfo.plan + '.' + expiry, env.LICENSE_SECRET);
    record = { orderId, name, email, plan: planInfo.plan, planName: planInfo.name, period: planInfo.period, amount: planInfo.amount, key, expires: expiry, paidAt: Number.isFinite(paidAt) ? paidAt : Date.now(), emailSent: false };
    const ttl = Math.min(31536000, Math.max(86400, Math.ceil((expiry - Date.now()) / 1000) + 86400));
    await env.PLANS_KV.put(purchaseKey, JSON.stringify(record), { expirationTtl: ttl });
    await env.PLANS_KV.put('email:' + email, JSON.stringify({ key, plan: planInfo.plan, expires: expiry }), { expirationTtl: ttl });
  }
  if (!record.emailSent) {
    try {
      await sendCode(env, record);
      record.emailSent = true;
      record.emailSentAt = Date.now();
      await env.PLANS_KV.put(purchaseKey, JSON.stringify(record), { expirationTtl: Math.min(31536000, Math.max(86400, Math.ceil((record.expires - Date.now()) / 1000) + 86400)) });
    } catch {
      record.emailSent = false;
    }
  }
  return json({ ok: true, plan: record.plan, planName: record.planName, name: record.name, email: record.email, key: record.key, expires: record.expires, emailSent: !!record.emailSent });
}

export async function onRequestGet({ env }) {
  return json({ ready: ready(env) });
}

export async function onRequestPost({ request, env }) {
  if (!ready(env)) return json({ error: 'Automated checkout is not configured yet.' }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }
  if (body.action === 'capture') {
    try { return await captureOrder(env, String(body.orderId || '')); }
    catch { return json({ error: 'Payment confirmation is temporarily unavailable. Your payment was not changed; please contact Nexra support.' }, 502); }
  }
  if (body.action !== 'create') return json({ error: 'Invalid checkout action.' }, 400);
  const plan = PLANS[body.plan];
  const period = body.period;
  if (!plan || !['month', 'year'].includes(period)) return json({ error: 'Choose a valid plan and payment period.' }, 400);
  try {
    const accessToken = await token(env);
    const origin = new URL(request.url).origin;
    const customId = 'nexra:' + body.plan + ':' + period;
    const order = await paypal(env, accessToken, '/v2/checkout/orders', {
      method: 'POST',
      headers: { 'PayPal-Request-Id': 'nexra-order-' + crypto.randomUUID() },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{
          reference_id: 'nexra-plan',
          custom_id: customId,
          description: 'Nexra.Ai ' + plan.name + ' plan (' + period + ')',
          amount: { currency_code: 'USD', value: plan[period] }
        }],
        payment_source: {
          paypal: {
            experience_context: {
              brand_name: 'Nexra.Ai',
              shipping_preference: 'NO_SHIPPING',
              user_action: 'PAY_NOW',
              return_url: origin + '/?checkout=return',
              cancel_url: origin + '/?checkout=cancelled'
            }
          }
        }
      })
    });
    const approve = (order.links || []).find(link => link.rel === 'payer-action' || link.rel === 'approve');
    if (!order.id || !approve?.href) return json({ error: 'PayPal did not return a checkout link.' }, 502);
    return json({ id: order.id, approveUrl: approve.href });
  } catch {
    return json({ error: 'PayPal checkout could not be started. Please try again.' }, 502);
  }
}
