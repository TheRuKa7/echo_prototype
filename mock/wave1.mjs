// Wave 1 (same file in Echo and Clarix): the workspace do-not-call list, alerts that pause campaigns, each agent's
// call handling (answer guardrail, phone menus, speech), re-running answers on past calls, and call diagnostics.
// Demo data only: nothing is sent or dialled. See docs/Echo-Clarix-Persona-Competitor-Audit-2026-11-03.md, Wave 1.

const ten = (p) => String(p ?? '').replace(/\D/g, '').slice(-10);
const nowIso = () => new Date().toISOString();
/** A stable number from a string, for demo values that do not change between loads. */
const hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

// ── Do-not-call list: scoped per workspace, used by every agent, upload and data source run ──
const dncByOrg = new Map();
function dncStore(org = 'org_moglix') {
  const k = org || 'org_moglix';
  if (!dncByOrg.has(k)) {
    dncByOrg.set(k, {
      map: new Map(),
      removed: [],
      settings: { auto: true, phrases: ["don't call", 'do not call', 'stop calling', 'remove my number', 'never call'] },
      seeded: false,
    });
  }
  return dncByOrg.get(k);
}
export const dncSettings = { auto: true, phrases: ["don't call", 'do not call', 'stop calling', 'remove my number', 'never call'] };
export function setDncAuto(auto, org = 'org_moglix') {
  dncStore(org).settings.auto = auto !== false;
}
const PHRASE = (s) => new RegExp(s.phrases.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
/** Adds people who asked not to be called (in a summary or an answer), once per workspace. */
export function dncScan(rows = [], org = 'org_moglix') {
  const st = dncStore(org);
  if (st.settings.auto) {
    const re = PHRASE(st.settings);
    for (const r of rows) {
      const text = [r.summary, ...Object.values(r.answers || {})].join(' ');
      const p = ten(r.phone); if (p.length === 10 && re.test(text) && !st.map.has(p)) st.map.set(p, { phone: p, name: r.caller_name || '', reason: 'Asked not to be called again on the call', source: 'auto', at: r.call_date || nowIso(), by: 'Echo', call_id: r.id });
    }
  }
  if (!st.seeded) {
    st.seeded = true;
    const ex = rows.find((r) => r.call_status === 'Answered' && /not given time|left before/i.test(r.status_reason || '') && ten(r.phone).length === 10);
    if (ex && !st.map.has(ten(ex.phone))) st.map.set(ten(ex.phone), { phone: ten(ex.phone), name: ex.caller_name || '', reason: 'Said: "Please don\'t call this number again"', source: 'auto', at: ex.call_date || nowIso(), by: 'Echo', call_id: ex.id });
    if (org === 'org_moglix') {
      st.map.set('9876500011', { phone: '9876500011', name: 'Shree Balaji Traders', reason: 'Asked by email to stop calls (ticket 4182)', source: 'manual', at: '2026-10-28T06:30:00.000Z', by: 'ops.buyer1@example.com', call_id: null });
    }
  }
}
export const onDnc = (phone, org = 'org_moglix') => dncStore(org).map.get(ten(phone)) || null;
export function dncList(q = '', org = 'org_moglix') { const t = String(q).trim().toLowerCase(); return [...dncStore(org).map.values()].filter((d) => !t || `${d.phone} ${d.name} ${d.reason}`.toLowerCase().includes(t)).sort((a, b) => String(b.at).localeCompare(String(a.at))); }
export function dncAdd({ phone, name = '', reason = '' } = {}, by = 'you', org = 'org_moglix') {
  const st = dncStore(org);
  const p = ten(phone); if (p.length !== 10) return { error: 'Enter a 10-digit number' };
  const why = String(reason || '').trim() || 'Added manually';
  const d = { phone: p, name: String(name).trim(), reason: why.slice(0, 200), source: 'manual', at: nowIso(), by, call_id: null }; st.map.set(p, d); return { ok: d };
}
export function dncRemove(phone, reason = '', by = 'you', org = 'org_moglix') {
  const st = dncStore(org);
  const p = ten(phone); const d = st.map.get(p); if (!d) return { error: 'That number is not on the list' };
  const why = String(reason || '').trim() || 'Removed manually';
  st.map.delete(p); st.removed.unshift({ ...d, removed_at: nowIso(), removed_by: by, removed_reason: why }); return { ok: true };
}
export const dncView = (q = '', org = 'org_moglix') => {
  const st = dncStore(org);
  return { list: dncList(q, org), removed: st.removed.slice(0, 10), settings: st.settings };
};

// ── Alerts: watch running campaigns; notify, and pause when a rule says so ──
export const ALERT_METRICS = [
  { key: 'failure_rate', label: 'Failure rate', unit: '%', dir: 'above', hint: 'Calls that did not connect (no answer, silent, system issue) among the last N dialled' },
  { key: 'connect_rate', label: 'Connect rate', unit: '%', dir: 'below', hint: 'Calls picked up among the last N dialled' },
  { key: 'system_issues', label: 'System issues', unit: 'calls', dir: 'above', hint: 'Calls lost to the line or our side among the last N dialled' },
  { key: 'credits', label: 'Credits left', unit: 'credits', dir: 'below', hint: 'The workspace balance' },
];
let alertRules = [
  { id: 'a1', on: true, metric: 'failure_rate', threshold: 50, window: 20, action: 'pause', channels: ['email', 'slack'] },
  { id: 'a2', on: true, metric: 'connect_rate', threshold: 30, window: 20, action: 'notify', channels: ['email'] },
  { id: 'a3', on: true, metric: 'credits', threshold: 2000, window: 0, action: 'pause', channels: ['email', 'slack'] },
];
export const CREDITS = { balance: 12400 };
const paused = new Map(); // campaign_id -> { reason, at, rule_id }
const live = new Map(); // campaign_id -> the running campaign's numbers now, over its last 20 dialled calls
const resumed = new Map(); // campaign_id -> rows dialled when resumed (a rule re-trips only on new calls)
const events = [];
const DIALLED = (r) => r.call_status && !['Bad data', 'Internal test call', 'In progress', 'Not planned'].includes(r.call_status);
function metricOf(rule, rows) {
  if (rule.metric === 'credits') return CREDITS.balance;
  const last = rows.filter(DIALLED).sort((a, b) => String(b.call_date).localeCompare(String(a.call_date))).slice(0, rule.window || 20);
  if (last.length < Math.min(5, rule.window || 20)) return null;
  const n = (f) => last.filter(f).length;
  if (rule.metric === 'failure_rate') return Math.round((100 * n((r) => ['Not picked', 'No reply', 'System issue'].includes(r.call_status))) / last.length);
  if (rule.metric === 'connect_rate') return Math.round((100 * n((r) => r.call_status === 'Answered')) / last.length);
  if (rule.metric === 'system_issues') return n((r) => r.call_status === 'System issue');
  return null;
}
const breached = (rule, v) => v != null && ((ALERT_METRICS.find((m) => m.key === rule.metric)?.dir === 'below') ? v < rule.threshold : v > rule.threshold);
const said = (rule, v) => { const m = ALERT_METRICS.find((x) => x.key === rule.metric); return `${m.label} ${v}${m.unit === '%' ? '%' : ' ' + m.unit} ${m.dir === 'below' ? 'below' : 'above'} ${rule.threshold}${m.unit === '%' ? '%' : ''}${rule.window && rule.metric !== 'credits' ? ` over the last ${rule.window} calls` : ''}`; };
/** byCampaign: Map(id -> { name, rows, running }). Updates paused campaigns and the event log; returns nothing. */
export function checkAlerts(byCampaign) {
  for (const [id, c] of byCampaign) {
    if (c.running) live.set(id, { campaign_id: id, campaign: c.name, dialled: c.rows.filter(DIALLED).length, ...Object.fromEntries(['failure_rate', 'connect_rate', 'system_issues'].map((k) => [k, metricOf({ metric: k, window: 20 }, c.rows)])) });
    else live.delete(id);
    if (!c.running || paused.has(id)) continue;
    const dialled = c.rows.filter(DIALLED).length; if (resumed.has(id) && dialled <= resumed.get(id)) continue;
    for (const rule of alertRules.filter((r) => r.on)) {
      const v = metricOf(rule, c.rows); if (!breached(rule, v)) continue;
      const key = `${id}:${rule.id}`; if (events.some((e) => e.key === key && !e.cleared)) continue;
      const msg = said(rule, v);
      events.unshift({ key, at: nowIso(), campaign_id: id, campaign: c.name, rule_id: rule.id, message: msg, action: rule.action === 'pause' ? 'Paused the campaign and told the owner' : 'Told the owner', channels: rule.channels, cleared: false });
      if (rule.action === 'pause') { paused.set(id, { reason: msg, at: nowIso(), rule_id: rule.id }); break; }
    }
  }
}
export const pausedOf = (id) => paused.get(id) || null;
export function pauseCampaign(id, by) { if (paused.has(id)) return false; paused.set(id, { reason: `Paused by ${by}`, at: nowIso(), rule_id: 'manual' }); return true; }
export function resumeCampaign(id, dialledNow = 0) { const p = paused.get(id); if (!p) return false; paused.delete(id); resumed.set(id, dialledNow); for (const e of events) if (e.campaign_id === id) e.cleared = true; return true; }
export const alertsView = () => ({ rules: alertRules, metrics: ALERT_METRICS, events: events.slice(0, 20), credits: CREDITS.balance, live: [...live.values()], paused: [...paused.entries()].map(([id, p]) => ({ campaign_id: id, ...p })) });
export function saveAlerts(list = []) {
  const ok = new Set(ALERT_METRICS.map((m) => m.key));
  alertRules = (Array.isArray(list) ? list : []).filter((r) => ok.has(r.metric)).slice(0, 12).map((r, i) => ({
    id: String(r.id || `a${Date.now()}${i}`), on: r.on !== false, metric: r.metric, threshold: Math.max(0, Number(r.threshold) || 0), window: r.metric === 'credits' ? 0 : Math.min(200, Math.max(10, Number(r.window) || 20)),
    action: r.action === 'pause' ? 'pause' : 'notify', channels: (r.channels || []).filter((c) => ['email', 'slack'].includes(c)),
  }));
  return alertsView();
}

// ── Call handling per agent: answer guardrail, phone menus (IVR), speech ──
const handling = new Map();
export const defaultHandling = () => ({
  guardrail: { on: true, min_seconds: 5, need_speech: true },
  ivr: { on: true, action: 'press', hint: 'Purchase or accounts', digits: '', wait_seconds: 20 },
  memory: { on: true, days: 30 },
  anytime: {
    flex: true,
    topics: [
      { id: 't1', name: 'Call me later', says: 'busy, call later, in a meeting, driving', action: 'callback', note: 'Ask for a time, confirm it, end politely.' },
      { id: 't2', name: 'Price or rate issue', says: 'rate, price, revise, cost went up', action: 'transfer', note: 'Do not negotiate. Offer to bring in the buyer now; if nobody is free, take a note for the buyer.' },
      { id: 't3', name: "Don't call me", says: "don't call, stop calling, not interested", action: 'dnc', note: 'Confirm once, apologise, end the call. The number joins the do-not-call list.' },
      { id: 't4', name: 'Who is this?', says: 'who are you, which company, is this a bot', action: 'answer', note: "Say you are the company's calling assistant for purchase orders, then go back to where you were." },
      { id: 't5', name: 'Send it on WhatsApp', says: 'send details, WhatsApp me, email me', action: 'message', note: 'Send the PO details on WhatsApp now and carry on.' },
    ],
  },
  speech: { boost: ['Moglix', 'PO', 'GRN', '{{plant_name}}', '{{contact_name}}'], pronounce: [{ word: 'Moglix', say: 'Mog-lix' }, { word: 'PO', say: 'P O' }, { word: 'GRN', say: 'G R N' }, { word: 'Hindustan Zinc', say: 'Hin-doo-staan Zinc' }] },
});
export const handlingOf = (agent) => ({ ...defaultHandling(), ...(handling.get(agent) || {}) });
export function saveHandling(agent, b = {}) {
  const d = defaultHandling(); const g = b.guardrail || d.guardrail; const v = b.ivr || d.ivr; const s = b.speech || d.speech; const m = b.memory || d.memory; const at = b.anytime || d.anytime;
  const h = {
    guardrail: { on: g.on !== false, min_seconds: Math.min(60, Math.max(1, Number(g.min_seconds) || 5)), need_speech: g.need_speech !== false },
    ivr: { on: v.on !== false, action: ['press', 'wait', 'hangup'].includes(v.action) ? v.action : 'press', hint: String(v.hint || '').slice(0, 80), digits: String(v.digits || '').replace(/[^0-9*#,]/g, '').slice(0, 12), wait_seconds: Math.min(90, Math.max(5, Number(v.wait_seconds) || 20)) },
    memory: { on: m.on !== false, days: Math.min(365, Math.max(1, Number(m.days) || 30)) },
    anytime: { flex: at.flex !== false, topics: (at.topics || []).filter((t) => String(t.name || '').trim()).slice(0, 20).map((t, i) => ({ id: String(t.id || `t${Date.now()}${i}`), name: String(t.name).trim().slice(0, 60), says: String(t.says || '').slice(0, 200),
      action: ['answer', 'callback', 'transfer', 'message', 'dnc', 'note'].includes(t.action) ? t.action : 'answer', note: String(t.note || '').slice(0, 300) })) },
    speech: { boost: [...new Set((s.boost || []).map((w) => String(w).trim()).filter(Boolean))].slice(0, 100), pronounce: (s.pronounce || []).filter((p) => String(p.word || '').trim() && String(p.say || '').trim()).slice(0, 100).map((p) => ({ word: String(p.word).trim(), say: String(p.say).trim() })) },
  };
  handling.set(agent, h); return h;
}

// ── Answer guardrail and re-running answers on past calls ──
const reran = new Map(); // row id -> { at, result }
const talk = (r) => Number(r.duration_seconds) || 0;
const hasAnswers = (r) => Object.values(r.answers || {}).some((v) => String(v ?? '').trim());
/** What a re-run would do to each row under its agent's guardrail; records it. rows are the calls in view. */
export function rerunAnswers(rows = [], by = 'you') {
  const out = { total: rows.length, filled: 0, cleared: 0, unchanged: 0, skipped_not_connected: 0, examples: [] };
  for (const r of rows) {
    const g = handlingOf(r.agent_key || r.agent).guardrail; let result;
    if (r.call_status !== 'Answered') { result = 'skipped'; out.skipped_not_connected++; }
    else if (g.on && talk(r) < g.min_seconds) { result = hasAnswers(r) ? 'cleared' : 'unchanged'; if (result === 'cleared') out.cleared++; else out.unchanged++; }
    else if (!hasAnswers(r)) { result = 'filled'; out.filled++; }
    else { result = 'unchanged'; out.unchanged++; }
    reran.set(r.id, { at: nowIso(), by, result });
    if (result === 'filled' || result === 'cleared') out.examples.length < 5 && out.examples.push({ id: r.id, caller: r.caller_name || r.phone, result, seconds: talk(r) });
  }
  return out;
}
export const rerunOf = (id) => reran.get(id) || null;

const ENGINE_VENDOR = {
  'saaras-v4': 'Sarvam', 'saarika-v2.5': 'Sarvam', 'soniox-stt-rt-v5': 'Soniox', 'nova-3': 'Deepgram', 'scribe-v2-realtime': 'ElevenLabs',
  'gpt-6-luna': 'OpenAI', 'gemini-2.5-flash': 'Google', 'claude-sonnet-5': 'Anthropic', 'deepseek-v4.1-flash': 'DeepSeek', 'mercury-voice': 'Inception',
  'bulbul-v3': 'Sarvam', 'bulbul-v2': 'Sarvam', 'sonic-3.6': 'Cartesia', 'eleven-v4': 'ElevenLabs', 'falcon-2': 'Murf',
  'gemini-live-2.5-flash': 'Google', 'gemini-3.8-live': 'Google',
};

// ── Diagnostics for one call: dials, per-turn cascaded waterfall, per-step metrics, tool calls, phone menu, why it ended ──
export function diagnosticsOf(d) {
  if (!d) return null;
  const h = hash(d.id); const hd = handlingOf(d.agent_key || d.agent); const answered = d.call_status === 'Answered';
  const eng = d.engine || {};
  const sttModel = eng.stt || 'saaras-v4';
  const llmModel = eng.mode === 's2s' ? (eng.s2s || 'gemini-live-2.5-flash') : (eng.llm || 'gpt-6-luna');
  const ttsModel = eng.tts || 'bulbul-v3';
  const vOf = (m, fb) => ENGINE_VENDOR[m] || fb;

  const rawTx = d.transcript || [];
  const callerMsgs = rawTx.filter((t) => /caller|user|human/i.test(t.who));
  const agentMsgs = rawTx.filter((t) => /agent|bot|assistant/i.test(t.who)).slice(0, 12);

  const turns = agentMsgs.map((t, i) => {
    const s = hash(d.id + i);
    const kind = i === 0 ? 'system' : 'caller';
    const userTxt = String(callerMsgs[Math.max(0, i - 1)]?.text || '');
    const agentTxt = String(t.text || '');
    const interrupted = i > 0 && (s >>> 3) % 9 === 0;
    const isSuperseded = interrupted && (s >>> 7) % 3 === 0;
    const isEmpty = kind === 'caller' && !isSuperseded && (s >>> 9) % 23 === 0;
    const outcome = isEmpty ? 'empty_transcript' : isSuperseded ? 'superseded' : 'spoken';

    const speech_ms = kind === 'system' ? 0 : (1400 + (s % 4800));
    const vad_hangover_ms = kind === 'system' ? 0 : (260 + (s % 190));
    const handoff_ms = kind === 'system' ? 0 : (8 + (s % 16));
    const stt_ms = kind === 'system' ? 0 : (115 + (s % 110));
    const llm_first = 180 + ((s >>> 5) % 240);
    const llm_ms = isEmpty ? 0 : (llm_first + 80 + ((s >>> 8) % 340));
    const tts_first_chunk_ms = isEmpty ? 0 : (125 + ((s >>> 11) % 140));
    const wire_ms = isEmpty ? 0 : (12 + ((s >>> 13) % 16));
    const gap_ms = isEmpty ? 0 : (6 + ((s >>> 14) % 24));
    const response_ms = isEmpty ? stt_ms : (stt_ms + llm_ms + tts_first_chunk_ms + gap_ms);
    const ttfa_ms = isEmpty ? null : (vad_hangover_ms + handoff_ms + response_ms + wire_ms);
    const ttsAudioMs = isEmpty ? 0 : Math.max(1200, Math.round((agentTxt.length / 15) * 1000));
    const total_ms = speech_ms + vad_hangover_ms + handoff_ms + response_ms + wire_ms + ttsAudioMs;

    const toolList = answered && i === 1 ? ['lookup_po'] : answered && i === agentMsgs.length - 1 ? ['submit_call_outputs'] : [];
    const steps = [];
    if (kind === 'caller') {
      steps.push({
        stage: 'stt', vendor: vOf(sttModel, 'Sarvam'), model: sttModel,
        first_output_ms: Math.max(45, stt_ms - 35), total_ms: stt_ms,
        status: isEmpty ? 'empty' : 'ok', error_kind: isEmpty ? 'empty' : null,
        audio_ms: speech_ms, chars: isEmpty ? 0 : userTxt.length || 38, tool_calls: [],
      });
    }
    if (!isEmpty) {
      steps.push({
        stage: 'llm', vendor: vOf(llmModel, 'OpenAI'), model: llmModel,
        first_output_ms: llm_first, total_ms: llm_ms,
        status: isSuperseded ? 'cancelled' : 'ok', error_kind: null,
        audio_ms: 0, chars: agentTxt.length, tool_calls: toolList,
      });
      steps.push({
        stage: 'tts', vendor: vOf(ttsModel, 'Sarvam'), model: ttsModel,
        first_output_ms: tts_first_chunk_ms, total_ms: tts_first_chunk_ms + Math.round(ttsAudioMs * 0.35),
        status: interrupted ? 'cancelled' : 'ok', error_kind: null,
        audio_ms: interrupted ? Math.round(ttsAudioMs * 0.45) : ttsAudioMs, chars: agentTxt.length, tool_calls: [],
      });
    }

    return {
      n: i + 1, kind, outcome, text: agentTxt.slice(0, 90),
      speech_ms, vad_hangover_ms, handoff_ms, stt_ms, llm_ms, tts_first_chunk_ms, wire_ms, response_ms,
      orchestrator_gap_ms: gap_ms, ttfa_ms, total_ms, interrupted,
      listen_ms: stt_ms, think_ms: llm_ms, speak_ms: tts_first_chunk_ms,
      steps,
    };
  });

  const callerSpoken = turns.filter((t) => t.kind === 'caller' && t.ttfa_ms != null).map((t) => t.ttfa_ms).sort((a, b) => a - b);
  const respList = turns.filter((t) => t.kind === 'caller' && t.outcome === 'spoken').map((t) => t.response_ms).sort((a, b) => a - b);
  const pct = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))] : null);
  const sysFirst = turns.find((t) => t.kind === 'system');

  const totSttMs = turns.reduce((s, t) => s + t.speech_ms, 0);
  const totTtsAudioMs = turns.reduce((s, t) => s + (t.steps.find((st) => st.stage === 'tts')?.audio_ms || 0), 0);
  const ttsCharsList = turns.map((t) => t.steps.find((st) => st.stage === 'tts')?.chars || 0).filter((n) => n > 0);
  const avgTtsChars = ttsCharsList.length ? Math.round(ttsCharsList.reduce((a, b) => a + b, 0) / ttsCharsList.length) : 0;
  const talkRatio = totSttMs > 0 ? Math.round((totTtsAudioMs / totSttMs) * 100) / 100 : 1.0;

  const talkSec = Number(d.duration_seconds) || 0;
  const talkMin = talkSec / 60;
  const sttUsd = +(talkMin * 0.006).toFixed(4);
  const llmUsd = +(talkMin * 0.011).toFixed(4);
  const ttsUsd = +((ttsCharsList.reduce((a, b) => a + b, 0) / 1000) * 0.015).toFixed(4);
  const telUsd = +(Math.ceil(talkSec / 60) * 0.008).toFixed(4);
  const totalUsd = +(sttUsd + llmUsd + ttsUsd + telUsd).toFixed(4);
  const totalInr = +(totalUsd * 85).toFixed(2);

  const po = (d.inputs || []).find((i) => /po_number|po_numbers/.test(i.key))?.value?.split(',')[0]?.trim();
  const tools = answered ? [
    { name: 'lookup_po', at: '0:04', args: { po_number: po || '—' }, status: 200, ms: 140 + (h % 220), result: po ? `PO ${po}: open, 2 lines` : 'no PO in the row' },
    ...(hasAnswers({ answers: Object.fromEntries((d.answers || []).map((a) => [a.key, a.value])) }) ? [{ name: 'save_answers', at: 'end', args: Object.fromEntries((d.answers || []).filter((a) => a.value).slice(0, 4).map((a) => [a.key, a.value])), status: 200, ms: 60 + (h % 90), result: 'Saved' }] : []),
  ] : [];
  const ivr = answered && hd.ivr.on && h % 4 === 0 ? { at: '0:03', detected: 'Phone menu: "Press 1 for sales, 2 for purchase, 3 for accounts"', action: hd.ivr.action === 'press' ? `Pressed ${hd.ivr.digits || '2'} (${hd.ivr.hint || 'purchase'})` : hd.ivr.action === 'wait' ? 'Waited for a person' : 'Hung up', after_ms: 2400 + (h % 1800) } : null;
  const ended = {
    'Not picked': ['no_answer', 'Rang out with no answer'], 'No reply': ['silence_timeout', 'Line connected but nobody spoke for 10 s'], 'System issue': ['dial_failed', `Carrier error SIP ${[480, 503, 486][h % 3]}`],
    Voicemail: ['voicemail_reached', 'Answering machine detected'], DND: ['blocked', 'Number is on DND or blocked the caller ID'], Answered: [(h % 3) ? 'caller_hung_up' : 'agent_ended_call', (h % 3) ? 'The supplier hung up' : 'The agent closed the call after its goal'],
  }[d.call_status] || ['in_progress', 'Not finished yet'];
  const g = hd.guardrail; const secs = Number(d.duration_seconds) || 0;
  const guard = !answered ? 'No answers: the call did not connect' : g.on && secs < g.min_seconds ? `Answers not saved: call under ${g.min_seconds} s (answer guardrail)` : 'Answers saved';

  return {
    summary: {
      p50_ms: pct(callerSpoken, 50),
      p90_ms: pct(callerSpoken, 95),
      ttfa_p50_ms: pct(callerSpoken, 50),
      ttfa_p95_ms: pct(callerSpoken, 95),
      greeting_ttfa_ms: sysFirst?.ttfa_ms ?? null,
      response_p50_ms: pct(respList, 50),
      turns: turns.length,
      empty_transcripts: turns.filter((t) => t.outcome === 'empty_transcript').length,
      superseded: turns.filter((t) => t.outcome === 'superseded').length,
      errors: turns.filter((t) => t.outcome === 'error').length,
      interruptions: turns.filter((t) => t.interrupted).length,
      slow_turns: turns.filter((t) => (t.ttfa_ms || 0) > 1400).length,
      talk_ratio: talkRatio,
      avg_tts_chars: avgTtsChars,
      packet_loss_pct: answered ? +((h % 5) * 0.08).toFixed(2) : 0,
      jitter_ms: answered ? 11 + (h % 14) : 0,
      cost_usd: totalUsd,
      cost_inr: totalInr,
      stage_cost: { stt: sttUsd, llm: llmUsd, tts: ttsUsd, telephony: telUsd },
    },
    turns, tools, ivr, ended: { code: ended[0], text: ended[1] }, guardrail: guard, rerun: rerunOf(d.id),
    dials: (d.dials || []).map((x) => ({ n: x.n, at: x.at, ring_seconds: x.ring_seconds, talk_seconds: x.talk_seconds, result: x.result, provider: x.provider, sip: x.result && /fail|issue|error/i.test(x.result) ? [480, 503, 486][hash(d.id + x.n) % 3] : 200 })),
    dnc: onDnc(d.phone),
  };
}
