// Cloudflare Pages Function. Lets a customer find their unlock code again by the email the owner
// saved it under in functions/api/admin.js, so they don't have to copy/paste the code themselves
// to use their plan on a different device or browser.
// Needs a KV namespace bound as PLANS_KV (Settings > Bindings in Cloudflare). Without it, this
// always reports the feature as not set up, and the site falls back to copy/paste codes.
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function onRequestGet({ request, env }) {
  const email = String(new URL(request.url).searchParams.get('email') || '').trim().toLowerCase();
  if (!email) return json({ error: 'Enter the email you paid with.' }, 400);
  if (!env.PLANS_KV) return json({ error: 'This feature is not set up yet.' }, 503);

  const raw = await env.PLANS_KV.get('email:' + email);
  if (!raw) return json({ error: 'No active plan found for that email.' }, 404);

  const data = JSON.parse(raw);
  if (Date.now() >= data.expires) return json({ error: 'That plan has ended. Pay again to keep it going.' }, 410);
  return json(data);
}
