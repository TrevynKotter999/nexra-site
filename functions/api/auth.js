const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }
});

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SESSION_DAYS = 30;

function toHex(buf) {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromHex(saltHex), iterations: 100000, hash: 'SHA-256' },
    keyMat,
    256
  );
  return toHex(bits);
}

async function sign(text, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

async function makeSessionCookie(email, secret) {
  const exp = Date.now() + SESSION_DAYS * 86400000;
  const payload = btoa(JSON.stringify({ email, exp })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sig = await sign(payload, secret);
  const val = `${payload}.${sig}`;
  return `nexra_session=${val}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`;
}

function clearSessionCookie() {
  return 'nexra_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax';
}

async function readSessionEmail(request, secret) {
  if (!secret) return null;
  const cookie = request.headers.get('cookie') || '';
  const m = cookie.match(/(?:^|;\s*)nexra_session=([^;]+)/);
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig) return null;
  if (sig !== await sign(payload, secret)) return null;
  try {
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const data = JSON.parse(atob(b64));
    if (!data?.email || Date.now() > Number(data.exp)) return null;
    return String(data.email);
  } catch {
    return null;
  }
}

async function getActivePlanForEmail(env, email) {
  if (!env.PLANS_KV || !email) return null;
  const rec = await env.PLANS_KV.get('email:' + email, 'json');
  if (!rec || !rec.key || !rec.plan) return null;
  if (rec.expires && Date.now() >= Number(rec.expires)) return null;
  return { plan: rec.plan, key: rec.key, expires: rec.expires || null };
}

export async function onRequestGet({ request, env }) {
  if (!env.PLANS_KV || !env.LICENSE_SECRET) return json({ loggedIn: false });
  const email = await readSessionEmail(request, env.LICENSE_SECRET);
  if (!email) return json({ loggedIn: false });
  const user = await env.PLANS_KV.get('user:' + email, 'json');
  if (!user) return json({ loggedIn: false });
  const active = await getActivePlanForEmail(env, email);
  return json({
    loggedIn: true,
    email: user.email,
    firstName: user.firstName || '',
    lastName: user.lastName || '',
    name: user.name || '',
    activePlan: active
  });
}

export async function onRequestPost({ request, env }) {
  if (!env.PLANS_KV || !env.LICENSE_SECRET) return json({ error: 'Accounts are not configured yet.' }, 503);
  let body = {};
  try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }

  if (body.action === 'logout') {
    return json({ ok: true, loggedIn: false }, 200, { 'Set-Cookie': clearSessionCookie() });
  }

  if (body.action === 'update-name') {
    const sessionEmail = await readSessionEmail(request, env.LICENSE_SECRET);
    if (!sessionEmail) return json({ error: 'Log in first.' }, 401);
    const firstName = String(body.firstName || '').trim().slice(0, 40);
    const lastName = String(body.lastName || '').trim().slice(0, 40);
    if (!firstName || !lastName) return json({ error: 'Enter both your first and last name.' }, 400);
    const user = await env.PLANS_KV.get('user:' + sessionEmail, 'json');
    if (!user) return json({ error: 'Account not found.' }, 404);
    user.firstName = firstName;
    user.lastName = lastName;
    user.name = `${firstName} ${lastName}`;
    await env.PLANS_KV.put('user:' + sessionEmail, JSON.stringify(user));
    const active = await getActivePlanForEmail(env, sessionEmail);
    return json({ ok: true, loggedIn: true, email: user.email, firstName, lastName, name: user.name, activePlan: active });
  }

  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email address.' }, 400);
  if (password.length < 6) return json({ error: 'Password must be at least 6 characters.' }, 400);

  if (body.action === 'signup') {
    const firstName = String(body.firstName || '').trim().slice(0, 40);
    const lastName = String(body.lastName || '').trim().slice(0, 40);
    if (!firstName || !lastName) return json({ error: 'Enter your first and last name.' }, 400);
    const existing = await env.PLANS_KV.get('user:' + email, 'json');
    if (existing) return json({ error: 'An account with that email already exists. Log in instead.' }, 409);
    const saltBytes = new Uint8Array(16);
    crypto.getRandomValues(saltBytes);
    const salt = toHex(saltBytes);
    const hash = await hashPassword(password, salt);
    const name = `${firstName} ${lastName}`;
    await env.PLANS_KV.put('user:' + email, JSON.stringify({ email, firstName, lastName, name, salt, hash, createdAt: Date.now() }));
    const active = await getActivePlanForEmail(env, email);
    return json(
      { ok: true, loggedIn: true, email, firstName, lastName, name, activePlan: active },
      200,
      { 'Set-Cookie': await makeSessionCookie(email, env.LICENSE_SECRET) }
    );
  }

  if (body.action === 'login') {
    const user = await env.PLANS_KV.get('user:' + email, 'json');
    if (!user) return json({ error: 'Wrong email or password.' }, 401);
    const hash = await hashPassword(password, user.salt);
    if (hash !== user.hash) return json({ error: 'Wrong email or password.' }, 401);
    const firstName = String(body.firstName || '').trim().slice(0, 40);
    const lastName = String(body.lastName || '').trim().slice(0, 40);
    if (firstName && lastName && (!user.firstName || !user.lastName)) {
      user.firstName = firstName;
      user.lastName = lastName;
      user.name = `${firstName} ${lastName}`;
      await env.PLANS_KV.put('user:' + email, JSON.stringify(user));
    }
    const active = await getActivePlanForEmail(env, email);
    return json(
      { ok: true, loggedIn: true, email: user.email, firstName: user.firstName || '', lastName: user.lastName || '', name: user.name || '', activePlan: active },
      200,
      { 'Set-Cookie': await makeSessionCookie(user.email, env.LICENSE_SECRET) }
    );
  }

  return json({ error: 'Unknown action.' }, 400);
}
