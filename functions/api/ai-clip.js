const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
});

export async function onRequestPost({ request, env }) {
  if (!env.AI) return json({ ok: false, error: 'no-ai' }, 503);
  let body = {};
  try { body = await request.json(); } catch { return json({ ok: false, error: 'bad request' }, 400); }

  const sentences = Array.isArray(body.sentences) ? body.sentences.slice(0, 60) : [];
  if (sentences.length < 2) return json({ ok: false, error: 'not enough speech' }, 400);

  const targetLen = Math.max(15, Math.min(300, Number(body.targetLen || 45)));
  const transcript = sentences.map((s, i) => `[${i}] (${Number(s.start).toFixed(1)}s-${Number(s.end).toFixed(1)}s): ${String(s.text || '').trim()}`).join('\n');

  const system = `You are a viral short-form video editor like OpusClip.
Given numbered transcript sentences with timestamps, pick ONE self-contained, engaging clip that has:
1. A clear opening hook/setup sentence (startIdx) so the viewer immediately understands what is happening.
2. A complete middle and satisfying payoff/punchline (endIdx) so it never cuts off mid-thought.
3. Ideal total duration close to ${targetLen} seconds (minimum 12s).
4. A short, scroll-stopping Hook Title (3 to 7 words, no quotes, no hashtags).
5. A virality score from 1 to 100.

Respond ONLY with valid JSON:
{"startIdx":0,"endIdx":3,"score":85,"hook":"Wait until he realizes this..."}`;

  try {
    const out = await env.AI.run('@cf/mistralai/mistral-small-3.1-24b-instruct', {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: transcript.slice(0, 6000) }
      ],
      response_format: { type: 'json_object' },
      max_tokens: 180
    });
    let parsed;
    if (out?.response && typeof out.response === 'object') {
      parsed = out.response;
    } else {
      const raw = String(out?.response ?? '');
      const m = raw.match(/\{[\s\S]*\}/);
      if (!m) return json({ ok: false, error: 'parse', raw: raw.slice(0, 200) }, 502);
      parsed = JSON.parse(m[0]);
    }
    const startIdx = Math.max(0, Math.min(sentences.length - 1, Math.floor(Number(parsed.startIdx))));
    const endIdx = Math.max(startIdx, Math.min(sentences.length - 1, Math.floor(Number(parsed.endIdx))));
    const start = Number(sentences[startIdx].start);
    const end = Number(sentences[endIdx].end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 8) {
      return json({ ok: false, error: 'invalid range' }, 502);
    }
    const score = Math.max(1, Math.min(100, Math.round(Number(parsed.score) || 75)));
    const hook = String(parsed.hook || '').replace(/^["']|["']$/g, '').trim().slice(0, 52);
    return json({ ok: true, start, end, score, hook });
  } catch (err) {
    return json({ ok: false, error: 'ai-busy', detail: err?.message || String(err) }, 503);
  }
}
