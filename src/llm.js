import { config } from './config.js';

/**
 * Thin OpenAI-compatible client (works with OpenAI, DeepSeek, Groq, LM Studio,
 * Ollama's /v1 endpoint and most local uncensored/abliterated model servers).
 *
 * - chatJSON(messages) → parsed JSON object (asks the model for strict JSON)
 * - chatText(messages) → plain string
 * - transcribe(bytes)  → voice-note text (needs a Whisper-style endpoint)
 * - Mock mode (LLM_MOCK=1) returns canned answers so everything is testable
 *   without any keys.
 */

async function postChat(body) {
  const headers = { 'content-type': 'application/json' };
  if (config.llm.apiKey) headers.authorization = `Bearer ${config.llm.apiKey}`;
  if (config.llm.reasoningEffort) body.reasoning_effort = config.llm.reasoningEffort;
  const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    // Some endpoints don't know response_format — retry once without it.
    if (body.response_format && (res.status === 400 || res.status === 422 || res.status === 500)) {
      const { response_format, ...rest } = body;
      return postChat(rest);
    }
    throw new Error(`LLM error ${res.status}: ${txt.slice(0, 300)}`);
  }
  return res.json();
}

export async function chatJSON(messages) {
  if (config.llm.mock) return mockChatJSON(messages);
  if (!config.llm.model) throw new Error('LLM_MODEL is not set in .env');
  const data = await postChat({
    model: config.llm.model,
    messages,
    temperature: 0.4,
    max_tokens: 700,
    response_format: { type: 'json_object' },
  });
  return parseJsonReply(data.choices?.[0]?.message?.content);
}

export async function chatText(messages) {
  if (config.llm.mock) return mockChatText(messages);
  if (!config.llm.model) throw new Error('LLM_MODEL is not set in .env');
  const data = await postChat({ model: config.llm.model, messages, temperature: 0.5, max_tokens: 500 });
  return String(data.choices?.[0]?.message?.content || '').trim();
}

export function parseJsonReply(text) {
  if (!text) throw new Error('empty LLM reply');
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const starts = [t.indexOf('{'), t.indexOf('[')].filter((i) => i >= 0);
  const ends = [t.lastIndexOf('}'), t.lastIndexOf(']')];
  if (starts.length) {
    const first = Math.min(...starts);
    const last = Math.max(...ends);
    if (last > first) t = t.slice(first, last + 1);
  }
  try {
    return JSON.parse(t);
  } catch {
    throw new Error('LLM reply was not valid JSON: ' + t.slice(0, 200));
  }
}

export async function transcribe(bytes, filename = 'voice.ogg', mimetype = 'audio/ogg') {
  if (config.llm.mock) return '[voice note: transcription skipped in mock mode]';
  const fd = new FormData();
  fd.append('file', new Blob([bytes], { type: mimetype }), filename);
  fd.append('model', config.llm.audioModel);
  const headers = {};
  if (config.llm.apiKey) headers.authorization = `Bearer ${config.llm.apiKey}`;
  const res = await fetch(`${config.llm.audioBaseUrl}/audio/transcriptions`, { method: 'POST', headers, body: fd });
  if (!res.ok) throw new Error(`transcription failed ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return String(data.text || '').trim();
}

/* ────────────────────────── mock mode ────────────────────────── */

const MOCK_QUESTIONS = {
  name: "What's your name?",
  age: 'How old are you?',
  city: 'Which city or suburb are you in?',
  availability: 'When are you usually available?',
  photos: 'Please send 2 recent photos 📸',
  date: 'Which day did you have in mind?',
  time: 'What time suits you?',
  duration: 'How long are you thinking?',
  location: 'Where would you like to meet?',
  companion: 'Any companion preference?',
  budget: 'What budget did you have in mind?',
};

function mockChatText(_messages) {
  return 'Sure 😊 (mock support reply)';
}

function mockChatJSON(messages) {
  const sys = messages.find((m) => m.role === 'system')?.content || '';
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
  const text = String(lastUser);

  if (sys.includes('TASK: CLASSIFY')) {
    const candidate = /\b(work|working|job|join|apply|recruit|position|vacancy|hiring|companion job)\b/i.test(text);
    const customer = /\b(book|booking|date|tonight|appointment|meeting|reserve|meet (?:someone|a girl|a lady)|available)\b/i.test(text);
    const type = candidate ? 'candidate' : customer ? 'customer' : 'unknown';
    const reply =
      type === 'candidate'
        ? "Hi! Lovely to meet you 💜 Are you keen to join us as a companion? What's your name?"
        : type === 'customer'
          ? 'Hi there 😊 I can help arrange that. What name should I use for you?'
          : 'Hi! Thanks for messaging 😊 Are you looking to book a date, or interested in working with us?';
    return { type, reply, extracted: {}, done: false, note: 'mock classification' };
  }

  // screening turn: pull whatever we can recognise out of the message
  const missing = (/STILL NEEDED: ([^\n]*)/.exec(sys)?.[1] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const extracted = {};

  const nameM = /\b(?:my name is|call me|name's)\s+([a-zA-Z][a-zA-Z'-]{1,30}(?:\s[a-zA-Z][a-zA-Z'-]{1,30})?)/i.exec(text);
  if (nameM) extracted.name = nameM[1];
  const ageM = /(?:^|\s)(1[6-9]|[2-9]\d)(?=\s|$)/.exec(text);
  if (ageM) extracted.age = Number(ageM[1]);
  const cityM = /\b(?:in|from|live in|based in|staying in)\s+((?!(?:a|an|the)\b)[a-zA-Z][a-zA-Z'-]*(?:\s(?!and\b)[a-zA-Z][a-zA-Z'-]*)?)/i.exec(text);
  if (cityM) extracted.city = cityM[1];
  const availM = /\b(weekends?|weekdays?|every ?day|every ?night|mornings?|afternoons?|evenings?|nights?|full ?time)\b/i.exec(text);
  if (availM) extracted.availability = text.trim().slice(0, 80);
  const dateM = /\b(friday|saturday|sunday|monday|tuesday|wednesday|thursday|tonight|today|tomorrow|next week|weekend)\b/i.exec(text);
  if (dateM) extracted.date = dateM[0];
  const timeM = /\b(\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i.exec(text);
  if (timeM) extracted.time = timeM[1];
  const durM = /\b(\d+(?:\.\d+)?\s*(?:hours?|hrs?|hr|night|nights|minutes?|mins?))\b/i.exec(text);
  if (durM) extracted.duration = durM[1];
  const locM = /\b(?:at|meet(?:ing)? at|place is)\s+([a-zA-Z][a-zA-Z0-9'\-\s]{2,60})/i.exec(text);
  if (locM) extracted.location = locM[1].trim();
  const budgetM = /\b(?:r\s?|rand\s?)(\d[\d\s]{1,7})\b/i.exec(text) || /\b(\d[\d\s]{1,7})\s*(?:rand|r)\b/i.exec(text);
  if (budgetM) extracted.budget = ('R' + budgetM[1]).trim();
  const compM = /\b(?:with|book|see)\s+([a-zA-Z][a-zA-Z'-]{2,30})\b/i.exec(text);
  if (compM) extracted.companion = compM[1];

  const learned = Object.keys(extracted).filter((k) => missing.includes(k));
  const remaining = missing.filter((k) => !learned.includes(k));
  let reply;
  if (!remaining.length) {
    reply = "Perfect, that's everything! The team will review and confirm shortly ✨";
  } else if (learned.length) {
    reply = `Thanks! ${MOCK_QUESTIONS[remaining[0]] || 'Tell me a bit more?'}`;
  } else {
    reply = MOCK_QUESTIONS[missing[0]] || 'Tell me a bit more?';
  }
  return { reply, extracted, done: remaining.length === 0, note: 'mock screening turn' };
}
