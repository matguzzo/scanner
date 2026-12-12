// Model adapters. Each returns { text, urls, model } where `urls` is the set of
// pages the provider's web search actually returned (or null if unknown).
const TIMEOUT_MS = 280000;

export function makeLlm(env, fetchImpl = fetch) {
  const provider = (env.LLM_PROVIDER || '').toLowerCase()
    || (env.ANTHROPIC_API_KEY ? 'anthropic' : env.GEMINI_API_KEY ? 'gemini' : env.OPENAI_API_KEY ? 'openai' : 'none');
  if (provider === 'anthropic') return anthropic(env, fetchImpl);
  if (provider === 'openai') return openai(env, fetchImpl);
  if (provider === 'gemini' || provider === 'google') return gemini(env, fetchImpl);
  if (provider === 'mock') return mock();
  return { provider: 'none', configured: false, async research() { throw new Error('No research model is configured.'); } };
}

function anthropic(env, fetchImpl) {
  const model = env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
  const key = env.ANTHROPIC_API_KEY;
  return {
    provider: 'anthropic', configured: !!key, model,
    async research({ system, user, maxSearches = 14 }) {
      const messages = [{ role: 'user', content: user }];
      const urls = new Set();
      let text = '';
      // A long search turn can pause; resend the assistant turn unchanged to continue.
      for (let i = 0; i < 6; i++) {
        const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            'x-api-key': key,
            'anthropic-version': env.ANTHROPIC_VERSION || '2023-06-01',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model, max_tokens: 8000, system, messages,
            tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: maxSearches }],
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`Model API error ${res.status}: ${body?.error?.message || 'unknown'}`);
        for (const block of body.content || []) {
          if (block.type === 'text') {
            text += block.text;
            for (const c of block.citations || []) if (c.url) urls.add(c.url);
          } else if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
            for (const r of block.content) if (r.url) urls.add(r.url);
          }
        }
        if (body.stop_reason !== 'pause_turn') break;
        messages.push({ role: 'assistant', content: body.content });
      }
      return { text, urls, model };
    },
  };
}

function openai(env, fetchImpl) {
  const model = env.OPENAI_MODEL;
  const key = env.OPENAI_API_KEY;
  return {
    provider: 'openai', configured: !!(key && model), model,
    async research({ system, user }) {
      const res = await fetchImpl('https://api.openai.com/v1/responses', {
        method: 'POST',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, instructions: system, input: user, tools: [{ type: 'web_search' }] }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Model API error ${res.status}: ${body?.error?.message || 'unknown'}`);
      let text = '';
      for (const item of body.output || []) {
        if (item.type !== 'message') continue;
        for (const part of item.content || []) if (part.type === 'output_text') text += part.text;
      }
      // This API does not list every page it opened, so sources are checked by fetching them.
      return { text, urls: null, model };
    },
  };
}

function gemini(env, fetchImpl) {
  const model = env.GEMINI_MODEL || 'gemini-3.8-flash';
  const key = env.GEMINI_API_KEY;
  return {
    provider: 'gemini', configured: !!key, model,
    async research({ system, user }) {
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          tools: [{ google_search: {} }],
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Model API error ${res.status}: ${body?.error?.message || 'unknown'}`);
      const cand = (body.candidates || [])[0];
      if (!cand) throw new Error(`Model returned no answer${body?.promptFeedback?.blockReason ? ` (${body.promptFeedback.blockReason})` : ''}.`);
      let text = '';
      for (const part of cand.content?.parts || []) if (typeof part.text === 'string' && !part.thought) text += part.text;
      // Grounding links are Google redirect URLs, not the pages themselves, so they
      // cannot be matched against cited sources. Every source is fetch-verified instead.
      return { text, urls: null, model };
    },
  };
}

// Demo mode: no model call and no claims about anyone. For trying the interface.
function mock() {
  return {
    provider: 'mock', configured: true, model: 'demo-mode',
    async research({ user }) {
      const brand = (user.match(/^brand: (.*)$/m) || [])[1] || 'Unknown';
      const hint = (user.match(/^possible owner .*?: (.*)$/m) || [])[1] || '';
      return {
        model: 'demo-mode', urls: new Set(),
        text: JSON.stringify({
          brand, brand_owner: hint || brand, owner_country: '', ownership_verified: false,
          ownership_source: '', ownership_note: 'Demo mode: no research model is connected, so nothing was searched.',
          local_operator: null,
          areas: [1, 2, 3, 4, 5, 6].map((id) => ({ id, searches: [], why: 'Demo mode: not researched.', evidence: [] })),
          certifications: [], summary: 'Demo mode: connect a research model to see results.',
        }),
      };
    },
  };
}
