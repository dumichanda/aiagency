#!/usr/bin/env node
/**
 * Check the AI brain: lists available models, then sends one tiny chat
 * completion and prints the reply, model and latency.
 *
 *   npm run ai:check              (uses .env)
 *   npm run ai:check -- --mock    (no keys needed)
 */
if (process.argv.includes('--mock')) process.env.LLM_MOCK = '1';

const { config } = await import('../src/config.js');
const llm = await import('../src/llm.js');

console.log(`AI brain: ${config.llm.mock ? 'MOCK' : `${config.llm.model} @ ${config.llm.baseUrl}`}`);

if (!config.llm.mock) {
  if (!config.llm.apiKey) {
    console.error('✗ LLM_API_KEY is not set. For Abliteration, get an ak_... key at https://abliteration.ai/sign-up');
    process.exit(1);
  }
  if (!config.llm.model) {
    console.error('✗ LLM_MODEL is not set.');
    process.exit(1);
  }

  // 1) list models
  try {
    const res = await fetch(`${config.llm.baseUrl}/models`, {
      headers: { authorization: `Bearer ${config.llm.apiKey}` },
    });
    if (res.ok) {
      const data = await res.json();
      const ids = (data.data || []).map((m) => m.id);
      console.log(`✓ /models reachable (${ids.length} model(s) visible)`);
      if (ids.length && ids.length <= 12) console.log('  ' + ids.join(', '));
    } else {
      console.error(`✗ /models returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
      process.exit(1);
    }
  } catch (err) {
    console.error('✗ Could not reach the API:', err.message);
    process.exit(1);
  }
}

// 2) one real chat completion (also verifies JSON mode used by the screening brain)
const t0 = Date.now();
try {
  const out = await llm.chatJSON([
    { role: 'system', content: 'TASK: CLASSIFY\nReply with STRICT JSON only: {"type": "candidate" | "customer" | "unknown", "reply": "<short>"}' },
    { role: 'user', content: 'Hi, I want to book a date tonight' },
  ]);
  console.log(`✓ chat + JSON mode OK (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  console.log('  reply:', JSON.stringify(out));
} catch (err) {
  console.error('✗ chat failed:', err.message);
  process.exit(1);
}
console.log('\nAI brain ready ✓');
