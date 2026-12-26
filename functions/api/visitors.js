const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
});

const TTL_90_DAYS = 60 * 60 * 24 * 90;

export async function onRequestPost({ request, env }) {
  if (!env.PLANS_KV) return json({ ok: false, error: 'PLANS_KV not bound.' }, 503);
  let body = {};
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Bad request.' }, 400); }

  if (body.action === 'stats') {
    if (!env.ADMIN_PASSWORD || body.password !== env.ADMIN_PASSWORD) {
      return json({ ok: false, error: 'Wrong password.' }, 403);
    }
    const page = await env.PLANS_KV.list({ prefix: 'visitor:live:', limit: 1000 });
    const now = Date.now();
    const live = (await Promise.all(page.keys.map(async k => {
      const v = await env.PLANS_KV.get(k.name, 'json');
      return v && now - Number(v.seenAt || 0) <= 65000 ? v : null;
    }))).filter(Boolean).sort((a, b) => b.seenAt - a.seenAt);

    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(now - i * 86400000).toISOString().slice(0, 10);
      const rec = await env.PLANS_KV.get('visitor:day:' + d, 'json') || { views: 0 };
      days.push({ date: d, views: Number(rec.views || 0) });
    }
    return json({ ok: true, liveCount: live.length, live, days });
  }

  const sid = String(body.sid || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  if (!sid) return json({ ok: false }, 400);

  if (body.action === 'leave') {
    await env.PLANS_KV.delete('visitor:live:' + sid);
    return json({ ok: true });
  }

  const ua = request.headers.get('user-agent') || '';
  const device = /Mobile|Android|iPhone|iPad/i.test(ua) ? 'Mobile' : 'Desktop';
  const country = (request.cf && request.cf.country) || 'Unknown';
  const plan = ['free', 'base', 'pro', 'max'].includes(body.plan) ? body.plan : 'free';
  const dark = Boolean(body.dark);
  const seenAt = Date.now();

  await env.PLANS_KV.put('visitor:live:' + sid, JSON.stringify({ sid, seenAt, country, device, plan, dark }), { expirationTtl: 65 });

  if (body.first) {
    const today = new Date().toISOString().slice(0, 10);
    const dayKey = 'visitor:day:' + today;
    const rec = await env.PLANS_KV.get(dayKey, 'json') || { views: 0 };
    rec.views = Number(rec.views || 0) + 1;
    await env.PLANS_KV.put(dayKey, JSON.stringify(rec), { expirationTtl: TTL_90_DAYS });
  }

  return json({ ok: true });
}
