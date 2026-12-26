// Cloudflare Pages Function. Private: only the site owner uses this, from admin.html.
// After confirming a PayPal payment by hand, this turns it into an unlock code for the customer.
// Secrets to set: ADMIN_PASSWORD (pick your own), LICENSE_SECRET (must match the one plan.js uses)
// Optional: bind a KV namespace as PLANS_KV (Settings > Bindings) so a customer's email can be
// used to look their plan back up on another device later (see functions/api/lookup.js).
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function sign(text, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(text));
  return [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost({ request, env }) {
  if (!env.ADMIN_PASSWORD || !env.LICENSE_SECRET) return json({ error: 'Add ADMIN_PASSWORD and LICENSE_SECRET in Cloudflare first.' }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }
  if (body.password !== env.ADMIN_PASSWORD) return json({ error: 'Wrong password.' }, 403);
  if (body.action === 'list-purchases') {
    if (!env.PLANS_KV) return json({ error: 'Purchase history needs the PLANS_KV binding.' }, 503);
    try {
      const page = await env.PLANS_KV.list({ prefix: 'purchase:', limit: 1000 });
      const purchases = (await Promise.all(page.keys.map(async item => {
        const value = await env.PLANS_KV.get(item.name, 'json');
        return value && value.orderId ? value : null;
      }))).filter(Boolean).sort((a, b) => b.paidAt - a.paidAt).slice(0, 100);
      return json({ purchases });
    } catch { return json({ error: 'Could not read purchase history.' }, 503); }
  }
  if (!['base', 'pro', 'max'].includes(body.plan)) return json({ error: 'Choose a plan.' }, 400);

  const days = body.period === 'year' ? 365 : 30;
  const expiry = Date.now() + days * 86400000;
  const key = body.plan + '.' + expiry + '.' + await sign(body.plan + '.' + expiry, env.LICENSE_SECRET);

  const email = String(body.email || '').trim().toLowerCase();
  const name = String(body.name || 'there').trim().slice(0, 120) || 'there';
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Enter a valid customer email.' }, 400);
  let saved = false;
  if (env.PLANS_KV) {
    const ttl = Math.max(60, Math.floor((expiry - Date.now()) / 1000));
    await env.PLANS_KV.put('key:' + key, JSON.stringify({ plan: body.plan, expires: expiry }), { expirationTtl: ttl });
    if (email) {
      await env.PLANS_KV.put('email:' + email, JSON.stringify({ key, plan: body.plan, expires: expiry }), { expirationTtl: ttl });
      saved = true;
    }
  }
  let emailSent = false, emailError = '';
  if (email && env.GMAIL_SCRIPT_URL && env.GMAIL_SCRIPT_SECRET) {
    try {
      const orderId = 'manual-' + crypto.randomUUID();
      const response = await fetch(env.GMAIL_SCRIPT_URL, {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          token: env.GMAIL_SCRIPT_SECRET,
          orderId,
          name,
          email,
          planName: body.plan[0].toUpperCase() + body.plan.slice(1),
          period: body.period === 'year' ? 'year' : 'month',
          key,
          expires: expiry
        })
      });
      const result = await response.json().catch(() => ({}));
      emailSent = !!(response.ok && result.ok);
      if (!emailSent) emailError = result.error || ('HTTP ' + response.status);
    } catch (e) { emailSent = false; emailError = e?.message || 'fetch failed'; }
  }
  return json({ key, expires: expiry, saved, emailSent, emailError: emailError || undefined });
}
