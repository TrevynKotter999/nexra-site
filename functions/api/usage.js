const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
});

const LIMITS = { free: 3, base: 15, pro: 30, max: 300 };
const TTL_45_DAYS = 60 * 60 * 24 * 45;

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function resolvePlan(rawKey, env) {
  const key = String(rawKey || '').trim().replace(/^["'`]+|["'`]+$/g, '');
  if (!key) return 'free';
  const codes = (env.FREE_CODES || '').split(',').map(c => c.trim()).filter(c => c.length >= 12);
  if (codes.includes(key)) return 'max';
  const norm = key.toLowerCase();
  if (env.PLANS_KV) {
    try {
      const kvRec = await env.PLANS_KV.get('key:' + norm, 'json');
      if (kvRec && kvRec.plan && (!kvRec.expires || Date.now() < +kvRec.expires)) return kvRec.plan;
    } catch {}
  }
  if (!env.LICENSE_SECRET) return 'free';
  const m = norm.match(/^(base|pro|max)\.(\d+)\.([0-9a-f]{8,})$/);
  if (!m) return 'free';
  const [, plan, expiry, mac] = m;
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(env.LICENSE_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(plan + '.' + expiry)))].map(b => b.toString(16).padStart(2, '0')).join('');
  if (mac === sig && Date.now() < +expiry) return plan;
  return 'free';
}

async function usageKey(request, env, key) {
  const month = new Date().toISOString().slice(0, 7);
  if (key) {
    const h = await sha256Hex('key:' + key);
    return { month, kvKey: `usage:key:${h.slice(0, 24)}:${month}` };
  }
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const h = await sha256Hex((env.LICENSE_SECRET || 'nexra') + ':ip:' + ip);
  return { month, kvKey: `usage:ip:${h.slice(0, 24)}:${month}` };
}

export async function onRequestGet({ request, env }) {
  if (!env.PLANS_KV) return json({ ok: false });
  const key = new URL(request.url).searchParams.get('key') || '';
  const { month, kvKey } = await usageKey(request, env, key);
  const record = await env.PLANS_KV.get(kvKey, 'json') || { used: 0, freeCap: false };
  return json({ ok: true, month, used: Number(record.used || 0), freeCap: Boolean(record.freeCap) });
}

export async function onRequestPost({ request, env }) {
  if (!env.PLANS_KV) return json({ ok: false });
  let body = {};
  try { body = await request.json(); } catch {}
  const key = typeof body.key === 'string' ? body.key.trim() : '';
  const action = body.action === 'freecap' ? 'freecap' : 'save';
  const plan = await resolvePlan(key, env);
  const limit = LIMITS[plan] ?? 3;
  const { month, kvKey } = await usageKey(request, env, key);
  const record = await env.PLANS_KV.get(kvKey, 'json') || { used: 0, freeCap: false };

  if (action === 'freecap') {
    record.freeCap = true;
    await env.PLANS_KV.put(kvKey, JSON.stringify(record), { expirationTtl: TTL_45_DAYS });
    return json({ ok: true, month, used: Number(record.used || 0), freeCap: true });
  }

  const current = Number(record.used || 0);
  if (current >= limit) {
    return json({ ok: false, error: `You have used all ${limit} clips for this month.`, month, used: current, limit }, 429);
  }
  record.used = current + 1;
  await env.PLANS_KV.put(kvKey, JSON.stringify(record), { expirationTtl: TTL_45_DAYS });
  return json({ ok: true, month, used: record.used, freeCap: Boolean(record.freeCap), limit });
}
