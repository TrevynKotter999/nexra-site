// Cloudflare Pages Function. Checks an unlock code: the owner's free code, or a code manually
// issued after a hand-confirmed PayPal payment (see functions/api/admin.js).
// Secrets to set: LICENSE_SECRET
// FREE_CODES: your own private codes, separated by commas (12+ characters each). Each unlocks Max, no expiry.
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function sign(text, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(text));
  return [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestGet({ request, env }) {
  const raw = new URL(request.url).searchParams.get('key') || '';
  const entered = raw.trim().replace(/^["'`]+|["'`]+$/g, '');
  if (!entered) return json({ error: 'Enter a code.' }, 400);

  // The owner's own free-access codes: unlock Max, never expire.
  const codes = (env.FREE_CODES || '').split(',').map(c => c.trim()).filter(c => c.length >= 12);
  if (codes.includes(entered)) return json({ plan: 'max', key: entered });

  const norm = entered.toLowerCase();
  if (env.PLANS_KV) {
    try {
      const kvRec = await env.PLANS_KV.get('key:' + norm, 'json');
      if (kvRec && kvRec.plan) {
        if (!kvRec.expires || Date.now() < +kvRec.expires) return json({ plan: kvRec.plan, key: norm, expires: kvRec.expires || null });
        return json({ error: 'This code has ended. Pay for another period to keep your plan.' }, 410);
      }
    } catch {}
  }

  if (!env.LICENSE_SECRET) return json({ error: 'Payments are not set up yet.' }, 503);

  // A code issued by functions/api/admin.js after a payment was confirmed by hand.
  const m = norm.match(/^(base|pro|max)\.(\d+)\.([0-9a-f]{8,})$/);
  if (m) {
    const [, plan, expiry, mac] = m;
    if (mac === await sign(plan + '.' + expiry, env.LICENSE_SECRET)) {
      if (Date.now() < +expiry) return json({ plan, key: norm, expires: +expiry });
      return json({ error: 'This code has ended. Pay for another period to keep your plan.' }, 410);
    }
  }
  return json({ error: 'That code was not found.' }, 404);
}
