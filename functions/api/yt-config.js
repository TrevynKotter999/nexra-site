const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
});

export async function onRequestGet({ env }) {
  const raw = typeof env.YT_SERVER_URL === 'string' ? env.YT_SERVER_URL.trim().replace(/\/+$/, '') : '';
  const valid = /^https?:\/\/.+/.test(raw);
  return json({ ready: valid, endpoint: valid ? raw : null });
}
