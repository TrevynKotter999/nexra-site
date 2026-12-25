// Shared helpers for the Nexra account system (D1-backed auth, sessions, usage limits).
// Bindings expected: env.NEXRA_DB (D1), env.GMAIL_SCRIPT_URL / env.GMAIL_SCRIPT_SECRET (mailer).

export const json = (data, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extraHeaders },
  });

const enc = new TextEncoder();

function toHex(buf) {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(bytes = 32) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return toHex(arr);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return toHex(digest);
}

// ---- Passwords (PBKDF2-SHA256, 150k iterations) ----

const PBKDF2_ITERATIONS = 150000;

export async function hashPassword(password) {
  const salt = randomHex(16);
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return { hash: toHex(bits), salt };
}

export async function verifyPassword(password, salt, expectedHash) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  const actual = toHex(bits);
  if (actual.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  return diff === 0;
}

export function isValidEmail(email) {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email || ''));
}

export function isValidPassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 256;
}

// ---- Sessions (opaque cookie token; only its hash is stored server-side) ----

const SESSION_COOKIE = 'nexra_session';
const SESSION_DAYS = 30;

export async function createSession(env, userId) {
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const expires = now + SESSION_DAYS * 86400000;
  await env.NEXRA_DB.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).bind(tokenHash, userId, now, expires).run();
  return { token, expires };
}

export function sessionCookieHeader(token, expires) {
  const maxAge = Math.max(0, Math.floor((expires - Date.now()) / 1000));
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

// Returns the logged-in user row (without password fields) or null.
export async function getSessionUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.NEXRA_DB.prepare(
    `SELECT u.id, u.email, u.email_verified, u.plan, u.plan_expires, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`
  ).bind(tokenHash).first();
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await env.NEXRA_DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }
  return row;
}

export async function destroySession(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return;
  const tokenHash = await sha256Hex(token);
  await env.NEXRA_DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

// ---- One-time tokens (email verification / password reset) ----

export async function createOneTimeToken(env, table, userId, ttlMs) {
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  await env.NEXRA_DB.prepare(
    `INSERT INTO ${table} (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`
  ).bind(tokenHash, userId, now, now + ttlMs).run();
  return token;
}

export async function consumeOneTimeToken(env, table, token) {
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.NEXRA_DB.prepare(
    `SELECT user_id, expires_at FROM ${table} WHERE token_hash = ?`
  ).bind(tokenHash).first();
  if (!row) return null;
  await env.NEXRA_DB.prepare(`DELETE FROM ${table} WHERE token_hash = ?`).bind(tokenHash).run();
  if (row.expires_at < Date.now()) return null;
  return row.user_id;
}

// ---- Mail ----
// Reuses the Gmail Apps Script mailer already configured for purchase-code emails
// (see functions/api/checkout.js / PAYMENTS_SETUP.md). That script's current contract
// is purchase-specific (orderId/planName/key/expires). Until the script also supports a
// generic {to, subject, text} message, a `kind` is sent so the script can be extended for
// account emails; if it ignores unknown kinds, sendMail() still reports an error rather
// than a silent false "sent".
export async function sendMail(env, { to, subject, text }) {
  if (!env.GMAIL_SCRIPT_URL || !env.GMAIL_SCRIPT_SECRET) return false;
  try {
    const response = await fetch(env.GMAIL_SCRIPT_URL, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: env.GMAIL_SCRIPT_SECRET, kind: 'account', to, email: to, subject, text, body: text }),
    });
    const data = await response.json().catch(() => ({}));
    return !!(response.ok && data.ok);
  } catch {
    return false;
  }
}

// ---- Plan / usage ----

// Keep these in sync with the PLANS table in index.html (the `saves` field).
export const PLAN_LIMITS = {
  free: { clipsPerMonth: 3 },
  base: { clipsPerMonth: 10 },
  pro: { clipsPerMonth: 30 },
  max: { clipsPerMonth: Infinity },
};

export function effectivePlan(user) {
  if (!user) return 'free';
  if (user.plan !== 'free' && user.plan_expires && user.plan_expires < Date.now()) return 'free';
  return user.plan || 'free';
}

export function currentPeriod() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export async function getUsage(env, userId) {
  const period = currentPeriod();
  const row = await env.NEXRA_DB.prepare(
    'SELECT saves FROM usage_counters WHERE user_id = ? AND period = ?'
  ).bind(userId, period).first();
  return row ? row.saves : 0;
}

// Atomically increments and returns {ok, saves, limit}. ok=false means the limit was already hit
// and the counter was NOT incremented, so a bypass requires a logged-in session with an untampered
// plan in D1 - not something a client can fake via localStorage.
export async function tryConsumeSave(env, user) {
  const plan = effectivePlan(user);
  const limit = PLAN_LIMITS[plan]?.clipsPerMonth ?? PLAN_LIMITS.free.clipsPerMonth;
  const period = currentPeriod();
  const used = await getUsage(env, user.id);
  if (used >= limit) return { ok: false, saves: used, limit };
  await env.NEXRA_DB.prepare(
    `INSERT INTO usage_counters (user_id, period, saves) VALUES (?, ?, 1)
     ON CONFLICT(user_id, period) DO UPDATE SET saves = saves + 1`
  ).bind(user.id, period).run();
  return { ok: true, saves: used + 1, limit };
}
