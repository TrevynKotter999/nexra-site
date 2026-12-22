// Cloudflare Pages Function. Checks with Stripe which plan a visitor has paid for.
// Secrets to set: STRIPE_SECRET_KEY, LICENSE_SECRET, PRICE_BASE, PRICE_BASE_YEARLY, PRICE_PRO, PRICE_MAX
// FREE_CODES: your private codes, separated by commas. Each one unlocks Max for free.
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function sign(text, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(text));
  return [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const entered = url.searchParams.get('key');
  const codes = (env.FREE_CODES || '').split(',').map(c => c.trim()).filter(c => c.length >= 12);
  if (entered && codes.includes(entered)) return json({ plan: 'max', key: entered });
  if (!env.STRIPE_SECRET_KEY || !env.LICENSE_SECRET) return json({ error: 'Payments are not set up yet.' }, 503);
  const stripe = async path => {
    const r = await fetch('https://api.stripe.com/v1/' + path, { headers: { authorization: 'Bearer ' + env.STRIPE_SECRET_KEY } });
    return r.ok ? r.json() : null;
  };
  const session = url.searchParams.get('session_id');
  const licence = entered;
  let id;

  if (session && /^cs_[A-Za-z0-9_]+$/.test(session)) {
    const s = await stripe('checkout/sessions/' + session);
    if (s && s.status === 'complete') id = s.subscription;
  } else if (licence) {
    const [sub, mac] = licence.split('.');
    if (/^sub_[A-Za-z0-9]+$/.test(sub) && mac === await sign(sub, env.LICENSE_SECRET)) id = sub;
  }
  if (!id) return json({ error: 'That purchase or key was not found.' }, 404);

  const s = await stripe('subscriptions/' + id);
  if (!s || !['active', 'trialing'].includes(s.status)) return json({ error: 'That subscription is not active.' }, 402);
  const price = s.items.data[0].price.id;
  const plan = { [env.PRICE_BASE]: 'base', [env.PRICE_BASE_YEARLY]: 'base', [env.PRICE_PRO]: 'pro', [env.PRICE_MAX]: 'max' }[price];
  if (!plan) return json({ error: 'Unknown plan.' }, 404);
  return json({ plan, key: id + '.' + await sign(id, env.LICENSE_SECRET) });
}
