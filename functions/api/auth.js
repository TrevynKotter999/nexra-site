// Cloudflare Pages Function: Nexra account system (signup/verify/login/logout/reset + legacy
// license-key redemption). Requires the NEXRA_DB (D1) binding; see PAYMENTS_SETUP.md.
import {
  json, hashPassword, verifyPassword, isValidEmail, isValidPassword,
  createSession, sessionCookieHeader, clearSessionCookieHeader,
  getSessionUser, destroySession,
  createOneTimeToken, consumeOneTimeToken, sendMail,
  effectivePlan, getUsage, PLAN_LIMITS,
} from './_lib/auth.js';

const VERIFY_TTL_MS = 24 * 3600 * 1000;
const RESET_TTL_MS = 1 * 3600 * 1000;

async function signLegacy(text, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(text));
  return [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function publicUser(user) {
  if (!user) return null;
  return {
    email: user.email,
    emailVerified: !!user.email_verified,
    plan: effectivePlan(user),
    planExpires: user.plan_expires || null,
  };
}

async function handleSignup(request, env, body) {
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!isValidEmail(email)) return json({ error: 'Enter a valid email address.' }, 400);
  if (!isValidPassword(password)) return json({ error: 'Password must be 8-256 characters.' }, 400);
  if (!env.NEXRA_DB) return json({ error: 'Accounts are not set up yet.' }, 503);

  const existing = await env.NEXRA_DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (existing) return json({ error: 'An account with that email already exists.' }, 409);

  const { hash, salt } = await hashPassword(password);
  const now = Date.now();
  const insert = await env.NEXRA_DB.prepare(
    'INSERT INTO users (email, password_hash, password_salt, email_verified, plan, created_at) VALUES (?, ?, ?, 0, ?, ?)'
  ).bind(email, hash, salt, 'free', now).run();
  const userId = insert.meta.last_row_id;

  const token = await createOneTimeToken(env, 'email_verifications', userId, VERIFY_TTL_MS);
  const origin = new URL(request.url).origin;
  const link = `${origin}/?verify=${token}`;
  const emailed = await sendMail(env, {
    to: email,
    subject: 'Verify your Nexra.Ai account',
    text: `Welcome to Nexra.Ai! Verify your email to finish setting up your account:\n\n${link}\n\nThis link expires in 24 hours.`,
  });

  const { token: sessionToken, expires } = await createSession(env, userId);
  return json(
    { ok: true, user: { email, emailVerified: false, plan: 'free', planExpires: null }, verificationEmailed: emailed },
    200,
    { 'set-cookie': sessionCookieHeader(sessionToken, expires) }
  );
}

async function handleLogin(request, env, body) {
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!env.NEXRA_DB) return json({ error: 'Accounts are not set up yet.' }, 503);
  const user = await env.NEXRA_DB.prepare(
    'SELECT id, email, password_hash, password_salt, email_verified, plan, plan_expires FROM users WHERE email = ?'
  ).bind(email).first();
  if (!user || !(await verifyPassword(password, user.password_salt, user.password_hash))) {
    return json({ error: 'Incorrect email or password.' }, 401);
  }
  const { token: sessionToken, expires } = await createSession(env, user.id);
  return json({ ok: true, user: publicUser(user) }, 200, { 'set-cookie': sessionCookieHeader(sessionToken, expires) });
}

async function handleLogout(request, env) {
  await destroySession(request, env);
  return json({ ok: true }, 200, { 'set-cookie': clearSessionCookieHeader() });
}

async function handleVerify(env, body) {
  const userId = await consumeOneTimeToken(env, 'email_verifications', String(body.token || ''));
  if (!userId) return json({ error: 'That verification link is invalid or has expired.' }, 400);
  await env.NEXRA_DB.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').bind(userId).run();
  return json({ ok: true });
}

async function handleResendVerify(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: 'Log in first.' }, 401);
  if (user.email_verified) return json({ ok: true, alreadyVerified: true });
  const token = await createOneTimeToken(env, 'email_verifications', user.id, VERIFY_TTL_MS);
  const origin = new URL(request.url).origin;
  const emailed = await sendMail(env, {
    to: user.email,
    subject: 'Verify your Nexra.Ai account',
    text: `Verify your email:\n\n${origin}/?verify=${token}\n\nThis link expires in 24 hours.`,
  });
  return json({ ok: true, emailed });
}

async function handleForgot(request, env, body) {
  const email = String(body.email || '').trim().toLowerCase();
  if (!env.NEXRA_DB) return json({ error: 'Accounts are not set up yet.' }, 503);
  const user = await env.NEXRA_DB.prepare('SELECT id, email FROM users WHERE email = ?').bind(email).first();
  // Always return ok so this endpoint can't be used to discover which emails have accounts.
  if (user) {
    const token = await createOneTimeToken(env, 'password_resets', user.id, RESET_TTL_MS);
    const origin = new URL(request.url).origin;
    await sendMail(env, {
      to: user.email,
      subject: 'Reset your Nexra.Ai password',
      text: `Reset your password:\n\n${origin}/?reset=${token}\n\nThis link expires in 1 hour. If you didn't request this, ignore this email.`,
    });
  }
  return json({ ok: true });
}

async function handleReset(env, body) {
  const password = String(body.password || '');
  if (!isValidPassword(password)) return json({ error: 'Password must be 8-256 characters.' }, 400);
  const userId = await consumeOneTimeToken(env, 'password_resets', String(body.token || ''));
  if (!userId) return json({ error: 'That reset link is invalid or has expired.' }, 400);
  const { hash, salt } = await hashPassword(password);
  await env.NEXRA_DB.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').bind(hash, salt, userId).run();
  // Reset is also a good moment to sign out any other sessions, including a stolen one.
  await env.NEXRA_DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
  return json({ ok: true });
}

// Lets an existing (pre-accounts) signed license key be attached to a logged-in account,
// so customers who already paid keep their plan after accounts launch.
async function handleRedeem(request, env, body) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: 'Log in first.' }, 401);
  const entered = String(body.key || '').trim();
  if (!env.LICENSE_SECRET) return json({ error: 'This is not set up yet.' }, 503);

  const codes = (env.FREE_CODES || '').split(',').map(c => c.trim()).filter(c => c.length >= 12);
  const keyHash = await (async () => {
    const enc = new TextEncoder();
    const digest = await crypto.subtle.digest('SHA-256', enc.encode(entered));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  })();

  const already = await env.NEXRA_DB.prepare('SELECT user_id FROM redeemed_keys WHERE key_hash = ?').bind(keyHash).first();
  if (already) return json({ error: 'That code has already been redeemed.' }, 409);

  let plan = null, expires = null;
  if (codes.includes(entered)) {
    plan = 'max'; expires = null; // free codes never expire
  } else {
    const m = entered.match(/^(base|pro|max)\.(\d+)\.([0-9a-f]{8,})$/);
    if (m) {
      const [, p, expiry, mac] = m;
      if (mac === await signLegacy(p + '.' + expiry, env.LICENSE_SECRET) && Date.now() < +expiry) {
        plan = p; expires = +expiry;
      }
    }
  }
  if (!plan) return json({ error: 'That code was not found or has ended.' }, 404);

  await env.NEXRA_DB.prepare('UPDATE users SET plan = ?, plan_expires = ? WHERE id = ?').bind(plan, expires, user.id).run();
  await env.NEXRA_DB.prepare('INSERT INTO redeemed_keys (key_hash, user_id, redeemed_at) VALUES (?, ?, ?)').bind(keyHash, user.id, Date.now()).run();
  return json({ ok: true, plan, planExpires: expires });
}

export async function onRequestGet({ request, env }) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ user: null });
  const used = await getUsage(env, user.id);
  const plan = effectivePlan(user);
  const limit = PLAN_LIMITS[plan]?.clipsPerMonth ?? PLAN_LIMITS.free.clipsPerMonth;
  return json({ user: publicUser(user), usage: { used, limit: Number.isFinite(limit) ? limit : null } });
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }
  switch (body.action) {
    case 'signup': return handleSignup(request, env, body);
    case 'login': return handleLogin(request, env, body);
    case 'logout': return handleLogout(request, env);
    case 'verify': return handleVerify(env, body);
    case 'resend-verify': return handleResendVerify(request, env);
    case 'forgot': return handleForgot(request, env, body);
    case 'reset': return handleReset(env, body);
    case 'redeem': return handleRedeem(request, env, body);
    default: return json({ error: 'Unknown action.' }, 400);
  }
}
