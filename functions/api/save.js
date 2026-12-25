// Cloudflare Pages Function: server-enforced usage limit. The Studio calls this once per
// finished clip export; the increment happens in D1 under the logged-in session, not in the
// browser, so raising a plan or usage count via localStorage/devtools has no effect here.
import { json, getSessionUser, tryConsumeSave } from './_lib/auth.js';

export async function onRequestPost({ request, env }) {
  if (!env.NEXRA_DB) return json({ error: 'Accounts are not set up yet.' }, 503);
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: 'Log in to save clips.' }, 401);
  const result = await tryConsumeSave(env, user);
  if (!result.ok) {
    return json({ error: 'You have reached this month\u2019s clip limit for your plan.', saves: result.saves, limit: result.limit }, 403);
  }
  return json({ ok: true, saves: result.saves, limit: Number.isFinite(result.limit) ? result.limit : null });
}
