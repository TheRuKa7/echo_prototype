// Campaign hook and report emails (ECH-260, 261, 262): settings, request log, schedule and sends.
// Kept apart from the agent record, so saving or publishing an agent never changes them.
import { randomUUID } from 'node:crypto';

const IST = 330 * 60000;
const OPEN_HOUR = 8, CLOSE_HOUR = 20;
const MAX_CONTACTS = 1000, MAX_EMAILS = 20;
const EMAIL = /^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/;
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ── IST clock: a Date shifted so its UTC parts read as India time ──
const ist = (t = Date.now()) => new Date(t + IST);
const dayText = (t) => { const d = ist(t); return `${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`; };
const timeText = (h, m = 0) => `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
const clockText = (t) => timeText(ist(t).getUTCHours(), ist(t).getUTCMinutes());
const whenText = (t) => `${DAY[ist(t).getUTCDay()]} ${dayText(t)}, ${clockText(t)}`;
/** The first moment after `from` that is Monday to Saturday (or the one weekday asked) at hh:mm IST. */
function nextAt(hh, mm, weekday = null, from = Date.now()) {
  const base = ist(from);
  for (let i = 0; i < 9; i++) {
    const t = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + i, hh, mm) - IST;
    const wd = ist(t).getUTCDay();
    if (t > from && wd !== 0 && (weekday === null || wd === weekday)) return t;
  }
  return from;
}
const inHours = (t = Date.now()) => { const h = ist(t).getUTCHours(); return h >= OPEN_HOUR && h < CLOSE_HOUR; };
const nextOpening = (t = Date.now()) => { const d = ist(t); const today = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), OPEN_HOUR) - IST; return today > t ? today : today + 86400000; };
const mask = (p) => { const d = String(p || '').replace(/\D/g, '').slice(-10); return d ? `${d.slice(0, 2)}••••••${d.slice(-2)}` : ''; };
const id = (n = 4) => randomUUID().replace(/-/g, '').slice(0, n * 2);

export function registerHooks(x) {
  const { on, json, fail, agents, agentByKey, campaigns, orgOf, credits, uniqueName, claimCampaign, dialCampaign, groupRows, fileRow, contactFrom, markRepeats, simulate, record, answersFor, who } = x;
  const hooks = new Map(); // agent key -> hook
  const mails = new Map(); // agent key -> report emails

  const phoneVar = (a) => a.input_variables.find((v) => v.type === 'phone')?.key;
  const nameVar = (a) => a.input_variables.find((v) => /^(contact_name|contact_person)$/.test(v.key))?.key;
  // Some agents use the phone number as their primary id: the sender's own id is then kept beside it, never written over the phone.
  const ownId = (a) => (a.primary_id_key === phoneVar(a) ? '' : a.primary_id_key);
  const extraVars = (a) => a.input_variables.filter((v) => ![phoneVar(a), nameVar(a), a.primary_id_key].includes(v.key));
  const fieldsOf = (a) => [
    { key: 'primary_id', required: true, note: ownId(a) || 'your own id' }, { key: 'phone', required: true, note: 'with country code' }, { key: 'name', required: false, note: nameVar(a) || '' },
    ...extraVars(a).map((v) => ({ key: v.key, required: !(v.optional || v.allow_empty), note: v.type })),
  ];
  const sampleContact = (a, i = 0) => ({
    primary_id: `${(/phone|mobile/i.test(ownId(a) || '') || !ownId(a) ? 'ID' : ownId(a).replace(/_.*/, '')).toUpperCase()}-${1001 + i}`, phone: `+9198000${String(10000 + i).slice(-5)}`, name: `Example Contact ${i + 1}`,
    ...Object.fromEntries(extraVars(a).map((v) => [v.key, String(v.sample ?? (v.type === 'number' ? '10' : 'example'))])),
  });
  const bodyOf = (a) => ({ request_id: 'acme-0001', contacts: [sampleContact(a)] });

  const blocked = (a, force = {}) => force.noMinutes || credits.view(a.org_id || 'org_moglix').balance <= 0 ? 'no minutes left' : a.archived_at ? 'the agent is off' : '';
  const runsNext = (s) => nextAt(s.hour, s.minute, s.every === 'weekly' ? s.weekday : null);
  const scheduleText = (s) => `${s.every === 'weekly' ? `Every ${DAY[s.weekday]}` : 'Monday to Saturday'} at ${timeText(s.hour, s.minute)}`;

  // ── Campaigns made by the hook: ordinary campaigns with a `hook` note ──
  function makeCampaign(a, hook, name, rows, requests, { at = Date.now(), holdUntil = null, mode = hook.mode } = {}) {
    const c = {
      campaign_id: `hook-${id(8)}`, org_id: a.org_id || 'org_moglix', name: uniqueName(name), agent: a.key, provider: 'gemini', source: 'hook', uploaded_by: 'Campaign hook',
      created_at: new Date(at).toISOString(), description: 'Started by the campaign hook', clarix_batch_id: null, hook: { mode, requests: requests.map((r) => r.ref) }, file_rows: rows.length,
      contacts: markRepeats(a, groupRows(a, rows).map((g) => contactFrom(a, g))),
    };
    claimCampaign(c.campaign_id); campaigns.push(c);
    if (holdUntil) { c.hold_until = holdUntil; c.paused = true; } else dialCampaign(c);
    for (const r of requests) Object.assign(r, { campaign_id: c.campaign_id, result: holdUntil ? r.result : 'Campaign started', tone: 'ok' });
    return c;
  }

  /** Rows of a request: the good ones ready for a campaign, the bad ones with a reason. */
  function checkRows(a, contacts, received) {
    const good = [], bad = [];
    contacts.forEach((c, i) => {
      const digits = String(c?.phone || '').replace(/\D/g, '');
      const missing = fieldsOf(a).filter((f) => f.required && !String(c?.[f.key] ?? '').trim()).map((f) => f.key);
      const reason = missing.length ? `${missing.join(', ')} missing` : !String(c.phone).trim().startsWith('+') || digits.length < 11 ? 'phone needs a country code and 10 digits' : '';
      if (reason) return bad.push({ row: i + 1, primary_id: c?.primary_id || '', reason });
      const ctx = { ...Object.fromEntries(extraVars(a).map((v) => [v.key, String(c[v.key] ?? '')])), [phoneVar(a) || 'contact_phone']: digits.slice(-10) };
      if (ownId(a)) ctx[ownId(a)] = String(c.primary_id);
      if (nameVar(a)) ctx[nameVar(a)] = String(c.name || '');
      good.push({ primary_id: String(c.primary_id), name: String(c.name || ''), received_at: received, row: { ...fileRow(a, ctx, i + 1), ref: String(c.primary_id), name: String(c.name || '') } });
    });
    return { good, bad };
  }

  /** One request from outside (or the simulator). Returns the reply code and body. */
  function accept(a, hook, key, body, force = {}) {
    const now = force.at || Date.now();
    const contacts = Array.isArray(body?.contacts) ? body.contacts : [];
    const log = (code, result, extra = {}) => {
      const r = { ref: id(), at: new Date(now).toISOString(), request_id: String(body?.request_id || '—'), sent: contacts.length, accepted: 0, rejected: [], code, result, tone: code < 300 ? 'ok' : 'bad', kind: code < 300 ? 'accepted' : 'refused', ...extra };
      hook.log.unshift(r); hook.log.length = Math.min(hook.log.length, 200);
      return r;
    };
    const refuse = (code, why) => { const r = log(code, `Refused: ${why}`); return { code, body: { error: why }, ref: r.ref }; };
    if (!key || key !== hook.key) return refuse(401, 'key not accepted');
    if (!hook.on || a.archived_at) return refuse(409, 'the hook is off');
    if (!body?.request_id) return refuse(422, 'request_id is missing');
    const seen = hook.replies.get(String(body.request_id));
    if (seen) { log(200, 'Already received. No new campaign'); return { code: 200, body: seen }; }
    if (contacts.length > MAX_CONTACTS) return refuse(413, 'more than 1,000 contacts');
    if (hook.mode === 'adhoc' && blocked(a, force)) return refuse(402, blocked(a, force));
    const { good, bad } = checkRows(a, contacts, new Date(now).toISOString());
    if (!good.length) { const r = log(422, 'Refused: no valid contacts', { rejected: bad }); return { code: 422, body: { error: 'no valid contacts', rejected: bad }, ref: r.ref }; }
    const rec = log(202, '', { accepted: good.length, rejected: bad });
    const reply = { request_id: body.request_id, accepted: good.length, rejected: bad };
    if (hook.mode === 'scheduled') {
      hook.waiting.push(...good.map((g) => ({ ...g, ref: rec.ref, request_id: rec.request_id })));
      const next = hook.nextRun ||= runsNext(hook.schedule);
      rec.result = `Waiting for ${whenText(next)}`; reply.runs_at = new Date(next).toISOString();
    } else {
      const late = force.afterHours ?? !inHours(now);
      const holdUntil = late ? nextOpening(now) : null;
      if (late) { rec.result = `Starts at the next opening, ${whenText(holdUntil)}`; reply.runs_at = new Date(holdUntil).toISOString(); }
      makeCampaign(a, hook, `${a.label} · Hook · ${dayText(now)} ${clockText(now)}`, good.map((g) => g.row), [rec], { at: now, holdUntil });
      reply.campaign_id = rec.campaign_id;
    }
    hook.replies.set(String(body.request_id), reply);
    return { code: 202, body: reply, ref: rec.ref };
  }

  /** Waiting rows with the same id: only the latest is called. */
  function latestRows(waiting) {
    const by = new Map(); for (const w of waiting) by.set(w.primary_id, w);
    return [...by.values()];
  }
  function runWaiting(a, hook, force = {}) {
    if (!hook.waiting.length) return { ran: 0 };
    const why = blocked(a, force);
    if (why) { hook.runError = { at: new Date().toISOString(), text: `The run did not start: ${why}. ${latestRows(hook.waiting).length} contacts are waiting.` }; return { ran: 0, error: hook.runError.text }; }
    const batch = hook.waiting; hook.waiting = []; hook.runError = null; // freeze the list first, so one run makes one campaign
    const refs = new Set(batch.map((w) => w.ref));
    const requests = hook.log.filter((r) => refs.has(r.ref));
    const rows = latestRows(batch).map((w) => w.row);
    const label = hook.schedule.every === 'weekly' ? 'Weekly' : 'Daily';
    const c = makeCampaign(a, hook, `${a.label} · ${label} · ${dayText(force.at || Date.now())}`, rows, requests, { mode: 'scheduled' });
    return { ran: rows.length, campaign_id: c.campaign_id };
  }

  /** Scheduled runs and held campaigns that are due. Called before anything is read. */
  function tick() {
    for (const [key, h] of hooks) {
      const a = agentByKey(key);
      if (!a || !h.on || h.mode !== 'scheduled' || !h.nextRun || h.nextRun > Date.now()) continue;
      runWaiting(a, h); h.nextRun = runsNext(h.schedule);
    }
    for (const c of campaigns) if (c.hold_until && c.hold_until <= Date.now()) { delete c.hold_until; c.paused = false; dialCampaign(c); }
  }

  function problemOf(hook) {
    if (hook.runError) return { kind: 'run', text: hook.runError.text };
    const real = hook.log.filter((r) => r.kind !== 'test').slice(0, 5);
    if (real.length === 5 && real.every((r) => r.kind === 'refused')) return { kind: 'refused', text: `Last 5 requests were refused: ${real[0].result.replace('Refused: ', '')}.` };
    return null;
  }

  function hookView(a) {
    tick();
    const h = hooks.get(a.key);
    if (!h) return { setup: false, on: false, pill: 'Off', problem: null };
    const fields = fieldsOf(a).map((f) => f.key);
    const added = fields.filter((f) => !h.fields.includes(f)), removed = h.fields.filter((f) => !fields.includes(f));
    const rows = latestRows(h.waiting);
    const pill = !h.on ? 'Off' : h.mode === 'adhoc' ? 'Ad hoc' : `${h.schedule.every === 'weekly' ? `Weekly ${DAY[h.schedule.weekday]}` : 'Daily'} ${String(h.schedule.hour).padStart(2, '0')}:${String(h.schedule.minute).padStart(2, '0')}`;
    return {
      setup: true, on: h.on, pill, mode: h.mode, schedule: h.schedule, schedule_text: scheduleText(h.schedule),
      path: `/hooks/v1/${h.id}`, key_hint: h.key.slice(-4), key_created: dayText(Date.parse(h.keyAt)),
      fields: fieldsOf(a), body: bodyOf(a), body_changed: added.length || removed.length ? { added, removed } : null,
      next_run: h.mode === 'scheduled' ? whenText(h.nextRun || runsNext(h.schedule)) : null,
      waiting: { contacts: rows.length, requests: new Set(h.waiting.map((w) => w.ref)).size,
        rows: h.waiting.map((w) => ({ name: w.name, phone: mask(w.row.phone), primary_id: w.primary_id, request_id: w.request_id, received: whenText(Date.parse(w.received_at)), replaced: !rows.includes(w) })) },
      log: h.log.map((r) => ({ ...r, time: whenText(Date.parse(r.at)) })), problem: problemOf(h),
    };
  }

  // ── Report emails ──
  const mailOf = (key) => { if (!mails.has(key)) mails.set(key, { on: false, emails: [], sends: [] }); return mails.get(key); };
  function dayNumbers(a) {
    const today = dayText(Date.now());
    const list = campaigns.filter((c) => c.agent === a.key && !c.archived_at && dayText(Date.parse(c.created_at)) === today);
    const lines = list.map((c) => {
      const rows = c.contacts; const made = rows.reduce((n, r) => n + ((r.attempts_detail || []).length || 0), 0);
      const answered = rows.filter((r) => r.status === 'completed').length;
      const retrying = rows.filter((r) => ['retry_scheduled', 'pending', 'queued', 'calling', 'in_progress', 'dialled', 'scheduled'].includes(r.status)).length;
      return { name: c.name, contacts: rows.length, made, answered, successful: rows.filter((r) => r.status === 'completed' && r.call_result === 'conversation').length, retrying,
        not_reached: rows.length - answered - retrying, rejected: (c.skipped_rows || []).length };
    });
    const sum = (k) => lines.reduce((n, l) => n + l[k], 0);
    return { lines, total: { contacts: sum('contacts'), made: sum('made'), answered: sum('answered'), successful: sum('successful'), not_reached: sum('not_reached'), retrying: sum('retrying'), rejected: sum('rejected') } };
  }
  function mailView(a) {
    const m = mailOf(a.key); const d = dayNumbers(a);
    return { ...m, max: MAX_EMAILS, campaigns_today: d.lines.length, next: whenText(Date.UTC(ist().getUTCFullYear(), ist().getUTCMonth(), ist().getUTCDate() + 1, 9) - IST),
      preview: { subject: `${a.label}: results for ${dayText(Date.now())}`, ...d } };
  }
  function saveMails(a, body) {
    const m = mailOf(a.key); const errors = [];
    if (typeof body.on === 'boolean') m.on = body.on;
    if (body.remove) m.emails = m.emails.filter((e) => e !== body.remove);
    for (const e of String(body.add || '').split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)) {
      if (!EMAIL.test(e)) errors.push(`${e} is not a valid email`);
      else if (m.emails.includes(e)) continue;
      else if (m.emails.length >= MAX_EMAILS) { errors.push(`You can add up to ${MAX_EMAILS} addresses`); break; }
      else m.emails.push(e);
    }
    if (body.add && m.emails.length && body.on === undefined && !m.sends.length) m.on = true;
    return errors;
  }

  // ── Routes ──
  const agentOr404 = (res, key) => { const a = agentByKey(key); if (!a) fail(res, 404, 'Agent not found'); return a; };
  const hookRoute = (method, tail, fn) => on(method, `/api/agents/:key/campaign-hook${tail}`, (ctx) => {
    const a = agentOr404(ctx.res, ctx.p.key); if (!a) return;
    const h = hooks.get(a.key);
    if (!h && !(method === 'GET' || (method === 'POST' && !tail))) return fail(ctx.res, 404, 'Generate the hook first');
    fn(ctx, a, h);
  });
  const reply = (ctx, a, extra = {}) => json(ctx.res, 200, { ...hookView(a), ...extra });
  const newKey = () => `echo_hk_${id(16)}`;

  hookRoute('GET', '', (ctx, a) => reply(ctx, a));
  hookRoute('POST', '', (ctx, a, h) => {
    if (h) return fail(ctx.res, 409, 'This agent already has a hook');
    const hook = { id: `hk_${id(2)}`, key: newKey(), oldKey: null, keyAt: new Date().toISOString(), on: true, mode: 'adhoc', schedule: { every: 'daily', weekday: 1, hour: 10, minute: 0 }, nextRun: null, fields: fieldsOf(a).map((f) => f.key), waiting: [], log: [], replies: new Map(), runError: null };
    hooks.set(a.key, hook); reply(ctx, a, { new_key: hook.key });
  });
  hookRoute('PATCH', '', (ctx, a, h) => {
    const b = ctx.body || {};
    if (b.waiting === 'run') { const r = runWaiting(a, h); if (r.error) return fail(ctx.res, 409, r.error); }
    if (b.waiting === 'discard') h.waiting = [];
    if (typeof b.on === 'boolean') h.on = b.on;
    if (b.schedule) {
      const s = { ...h.schedule, ...b.schedule };
      if (![0, 30].includes(s.minute) || s.hour < 8 || s.hour > 18 || (s.hour === 18 && s.minute) || s.weekday < 1 || s.weekday > 6) return fail(ctx.res, 400, 'Pick a time from 8:00 AM to 6:00 PM, Monday to Saturday');
      h.schedule = s;
    }
    if (b.mode === 'adhoc' && h.waiting.length) return fail(ctx.res, 409, 'Run or discard the waiting contacts first');
    if (b.mode === 'adhoc' || b.mode === 'scheduled') h.mode = b.mode;
    h.nextRun = h.mode === 'scheduled' ? runsNext(h.schedule) : null;
    reply(ctx, a);
  });
  hookRoute('POST', '/replace-key', (ctx, a, h) => { h.oldKey = h.key; h.key = newKey(); h.keyAt = new Date().toISOString(); reply(ctx, a, { new_key: h.key }); });
  hookRoute('POST', '/test', (ctx, a, h) => {
    const { good, bad } = checkRows(a, bodyOf(a).contacts, new Date().toISOString());
    h.log.unshift({ ref: id(), at: new Date().toISOString(), request_id: 'test', sent: 1, accepted: good.length, rejected: bad, code: 200, result: 'Test received. No call placed', tone: 'ok', kind: 'test' });
    h.fields = fieldsOf(a).map((f) => f.key);
    reply(ctx, a, { message: 'Test received. No call was placed.' });
  });
  hookRoute('POST', '/run-now', (ctx, a, h) => { const r = runWaiting(a, h); if (r.error) return fail(ctx.res, 409, r.error); reply(ctx, a, { message: `One campaign started with ${r.ran} contacts.` }); });
  hookRoute('POST', '/discard', (ctx, a, h) => { h.waiting = []; h.runError = null; reply(ctx, a); });
  // Prototype only: what an outside system would send, and the clock moved to the next run.
  hookRoute('POST', '/simulate', (ctx, a, h) => {
    const kind = ctx.body?.kind || 'good';
    if (kind === 'next_run') {
      if (h.mode !== 'scheduled') return fail(ctx.res, 400, 'Switch to On a schedule first');
      const at = h.nextRun || runsNext(h.schedule);
      const r = runWaiting(a, h, { at, noMinutes: !!ctx.body?.noMinutes });
      h.nextRun = nextAt(h.schedule.hour, h.schedule.minute, h.schedule.every === 'weekly' ? h.schedule.weekday : null, at);
      return reply(ctx, a, { message: r.error || (r.ran ? `The run started one campaign with ${r.ran} contacts.` : 'Nothing was waiting, so no campaign was made.') });
    }
    const n = h.log.length + 1;
    const contacts = [0, 1, 2].map((i) => sampleContact(a, (n % 40) * 3 + i));
    if (kind === 'bad_rows') { contacts[1].phone = '98000'; delete contacts[2].primary_id; }
    if (kind === 'none_valid') contacts.forEach((c) => { c.phone = ''; });
    if (kind === 'too_many') contacts.push(...Array.from({ length: 998 }, (_, i) => sampleContact(a, i)));
    let body = { request_id: `acme-${String(n).padStart(4, '0')}`, contacts };
    // The repeated primary id of flow C: the first contact of the last request again, with a new name.
    if (kind === 'same_contact') { const last = h.waiting[h.waiting.length - 1]; if (last) contacts[0] = { ...contacts[0], primary_id: last.primary_id, name: `${last.name} (updated)` }; }
    if (kind === 'repeat') { const last = [...h.replies.keys()].pop(); if (!last) return fail(ctx.res, 400, 'Send a good request first'); body = { ...body, request_id: last }; }
    const key = kind === 'wrong_key' ? 'echo_hk_wrong' : kind === 'old_key' ? h.oldKey : h.key;
    if (kind === 'old_key' && !h.oldKey) return fail(ctx.res, 400, 'Replace the key first');
    const off = kind === 'hook_off' ? { ...h, on: false } : h;
    const r = accept(a, off, key, body, { noMinutes: kind === 'no_minutes' && h.mode === 'adhoc', afterHours: kind === 'after_hours' });
    reply(ctx, a, { message: `Reply ${r.code}${r.body.error ? `: ${r.body.error}` : r.body.accepted !== undefined ? `: ${r.body.accepted} accepted, ${r.body.rejected.length} rejected` : ''}` });
  });

  // The address an outside system calls (localhost only; the public demo cannot be reached from outside).
  on('POST', '/hooks/v1/:hook', ({ req, res, p, body }) => {
    const found = [...hooks].find(([, h]) => h.id === p.hook);
    if (!found) return fail(res, 404, 'Unknown hook');
    const a = agentByKey(found[0]);
    const r = accept(a, found[1], String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''), body);
    json(res, r.code, r.body);
  }, { open: true });

  on('GET', '/api/agents/:key/report-emails', ({ res, p }) => { const a = agentOr404(res, p.key); if (a) json(res, 200, mailView(a)); });
  on('PUT', '/api/agents/:key/report-emails', ({ res, p, body }) => { const a = agentOr404(res, p.key); if (!a) return; const errors = saveMails(a, body || {}); json(res, 200, { ...mailView(a), errors }); });
  on('POST', '/api/agents/:key/report-emails/test', ({ res, p }) => {
    const a = agentOr404(res, p.key); if (!a) return;
    if (!mailOf(a.key).emails.length) return fail(res, 400, 'Add an email first');
    json(res, 200, { ...mailView(a), message: `Test email sent to ${who()}. This is a prototype, so nothing leaves your browser.` });
  });
  on('POST', '/api/agents/:key/report-emails/resend', ({ res, p, body }) => {
    const a = agentOr404(res, p.key); if (!a) return;
    const s = mailOf(a.key).sends.find((y) => y.date === body?.date); if (s) { s.sent += s.failed.length; s.failed = []; }
    json(res, 200, mailView(a));
  });

  // ── Seeds: one ad hoc agent with 14 campaigns today, one daily with 42 waiting, the rest not set up ──
  function finished(a, c, i) {
    c.contacts.forEach((r, j) => {
      const kind = (i + j) % 5 === 4 ? 'ring_out' : 'answered';
      const att = record(1, simulate({ kind, result: kind === 'answered' ? ((i + j) % 7 === 3 ? 'disconnected_early' : 'conversation') : null, seed: `${c.campaign_id}:${j}`, startedAt: c.created_at, did: '08000000101' }));
      Object.assign(r, { attempts_detail: [att], attempts: 1, status: att.mapped.status, call_result: att.mapped.result || null, reason: att.mapped.reason || null, outputs: att.mapped.result === 'conversation' ? answersFor(a, r.context) : {} });
    });
  }
  function seed() {
    const own = agents.filter((a) => (a.org_id || 'org_moglix') === 'org_moglix' && phoneVar(a) && a.ozonetel_campaign);
    const adhoc = own.find((a) => /POST PO - Clarix/i.test(a.label)) || own[0];
    const daily = own.find((a) => a !== adhoc && /RFX Quote Agent/i.test(a.label)) || own.find((a) => a !== adhoc);
    if (!adhoc || !daily) return;
    const base = (on_, mode, a) => ({ id: `hk_${id(2)}`, key: newKey(), oldKey: null, keyAt: new Date(Date.now() - 2 * 86400000).toISOString(), on: on_, mode, schedule: { every: 'daily', weekday: 1, hour: 10, minute: 0 }, nextRun: null, fields: fieldsOf(a).map((f) => f.key), waiting: [], log: [], replies: new Map(), runError: null });

    const h1 = base(true, 'adhoc', adhoc); hooks.set(adhoc.key, h1);
    const start = ist(); const midnight = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()) - IST;
    for (let i = 0; i < 14; i++) {
      // Spread between midnight and now, so all 14 fall on today whenever the demo is opened.
      const at = midnight + Math.round(((Date.now() - midnight) * (i + 1)) / 15);
      const size = 3 + (i % 4);
      const { good, bad } = checkRows(adhoc, Array.from({ length: size }, (_, j) => sampleContact(adhoc, i * 7 + j)), new Date(at).toISOString());
      const rec = { ref: id(), at: new Date(at).toISOString(), request_id: `acme-${String(i + 1).padStart(4, '0')}`, sent: size, accepted: good.length, rejected: bad, code: 202, result: 'Campaign started', tone: 'ok', kind: 'accepted' };
      h1.log.unshift(rec);
      const c = makeCampaign(adhoc, h1, `${adhoc.label} · Hook · ${dayText(at)} ${clockText(at)}`, good.map((g) => g.row), [rec], { at, holdUntil: Date.now() + 365 * 86400000 });
      delete c.hold_until; c.paused = false;
      if (i < 11) finished(adhoc, c, i);
      h1.replies.set(rec.request_id, { request_id: rec.request_id, accepted: good.length, rejected: bad, campaign_id: c.campaign_id });
    }

    const h2 = base(true, 'scheduled', daily); hooks.set(daily.key, h2);
    h2.nextRun = runsNext(h2.schedule);
    for (let i = 0; i < 6; i++) {
      const at = Date.now() - (6 - i) * 50 * 60000;
      const { good } = checkRows(daily, Array.from({ length: 7 }, (_, j) => sampleContact(daily, i * 7 + j)), new Date(at).toISOString());
      const rec = { ref: id(), at: new Date(at).toISOString(), request_id: `acme-d${i + 1}`, sent: 7, accepted: 7, rejected: [], code: 202, result: `Waiting for ${whenText(h2.nextRun)}`, tone: 'ok', kind: 'accepted' };
      h2.log.unshift(rec);
      h2.waiting.push(...good.map((g) => ({ ...g, ref: rec.ref, request_id: rec.request_id })));
      h2.replies.set(rec.request_id, { request_id: rec.request_id, accepted: 7, rejected: [] });
    }
    const yesterday = dayText(Date.now() - 86400000), before = dayText(Date.now() - 2 * 86400000);
    mails.set(daily.key, { on: true, emails: ['ops@example.com', 'scm@example.com', 'buying@example.com'], sends: [{ date: yesterday, sent: 3, failed: [] }, { date: before, sent: 2, failed: [{ email: 'scm@example.com', reason: 'mailbox full' }] }] });
  }
  seed();

  return { tick, requestsOf: (c) => (c.hook ? (hooks.get(c.agent)?.log || []).filter((r) => r.campaign_id === c.campaign_id) : []) };
}
