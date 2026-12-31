// Local stand-in for the two Echo backends, so the live frontend runs unchanged:
//   dataload  on :8090  (API_BASE in environment.ts)
//   backend   on :8080  (WEBRTC_BASE: /webrtc/*, /api/live, webrtc start_call)
// One process serves both ports from the same in-memory state, built from the
// synthetic scenario.json. Dates are shifted so the sample reads as "today".
// It copies live behaviour on purpose, including the gaps found in Phase 0:
// rows that never connect stay "dialled", so their campaign stays "running".
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID, randomInt } from 'node:crypto';
import { writeXlsx, readXlsx, zip } from './xlsx.mjs';
import { PI_ORG, PI_ROUTE, PI_USERS, piAgent, piCampaign } from './pi-seed.mjs';
import { applySaaniyaV3 } from './saaniya-seed.mjs';
import { validateConverterConfig, runInputConverter, runOutputConverter } from './converter-engine.mjs';
import { trackerAgent, trackerCampaign } from './rows-seed.mjs';
import { simulate, record, reOutcome, planAttempts, rowTiming, RETRY } from './ozonetel.mjs';
import { INTEGRATION_CATALOG } from './integrations.mjs';
import { OUTCOMES, DEFAULT_RETRY, retryAgain, contactOutcome, setNoReplyUnder, noAnswers } from './outcome.mjs';
import { registerReports } from './reports.mjs';
import { decideStatus, resultFromAnswers, scopeRows, buildReport, rowsInBox, exportTable, agentChoices, normalisePhone, callingReport, personOutcome, checkOutcomeChange, neighbours, ANSWERED_REASONS, filterRows, logFilters, campaignSummaries, filterCampaigns, followUpRows, followUpAction,
  statsByAgent, unitsFor, campaignStats, columnValues, followChecklist, FOLLOW_COLUMNS, tasksSummary, actionNeeded, actionAct, ACTION_COLUMNS, agentStats, unitLabel, flatValues, campaignColumns,
  setAgentMetrics, allCountryRules, setCountryRule, resetCountryRule, registerCheck, countriesOf, retryPreview, checkUploadRow, uploadNote, agentTips, RETRY_SCHEDULES, retryRules, retryRuleOf, retryGaps, retryPlan, defaultRetryRule, callSteps, sendMessage, presentSheet, buildDummyRow, cleanRetryRule } from './calling-report.mjs';
import { defaultGoalConfig, evaluateCallGoals, evaluateCampaignGoals } from './goal-engine.mjs';
/** Number columns of a row's upload, for counting by POs, items and other per-agent stats. */
const numbersOf = (ctx) => Object.fromEntries(Object.entries(ctx || {}).filter(([, v]) => v !== '' && v != null && typeof v !== 'object' && !isNaN(Number(v))).map(([k, v]) => [k, Number(v)]));
import { registerCredits } from './credits.mjs';
import { registerHooks } from './hooks.mjs';
import { registerBuilder, readTable } from './builder.mjs';
import { PEOPLE, auditRequest, auditView, AUDIT_COLUMNS, securityView, saveSecurity, testSso, newScimToken, deleteContact, isDeleted, supplierView } from './wave4.mjs';
import { accessView, accessCreate, accessUpdate, accessRemove, accessActorFor, accessMe, setPreview, previewBlock, previewShape, seesCampaign, claimCampaign } from './access.mjs';
import { liveCalls, liveAction, BUYER_LIST, telephonyView, testCarrier, connectCarrier, disconnectCarrier, saveSlots, copilotAnswer, COPILOT_SUGGESTIONS } from './wave3.mjs';
import { qaScorecard, saveQa, testsView, runTests, scenariosFromCalls, versionsView, saveDraft, publishDraft, setSplit, memoryOf } from './wave2.mjs';
import { slotsFor, estimateRun, planStart, releaseDue, pendingStarts } from './campaign-plan.mjs';
import { dncScan, dncView, dncAdd, dncRemove, dncSettings, setDncAuto, onDnc, alertsView, saveAlerts, resumeCampaign, pauseCampaign, handlingOf, saveHandling, rerunAnswers, diagnosticsOf } from './wave1.mjs';
import { CONNECTORS, testConnection, suggestMapping, buildCalls, markCalled, callsCsv, writeBackPreview, nextRuns, getSetup, saveSetup, defaultSetup, runsOf, addRun, webhookUrl, hasSetup, FILTER_OPS, SOURCE_COLUMNS } from './data-sources.mjs';

const DATALOAD_PORT = Number(process.env.ECHO_API_PORT || 8090);
const BACKEND_PORT = Number(process.env.ECHO_WEBRTC_PORT || 8080);
const CLARIX_URL = process.env.CLARIX_URL || 'http://localhost:8081';

// ── Scenario, shifted to now ─────────────────────────────────────────────────
const raw = JSON.parse(readFileSync(new URL('./scenario.json', import.meta.url), 'utf8'));
// Whole days only, so the Echo and Clarix mocks agree whenever each was started.
const SHIFT = Math.floor((Date.now() - Date.parse(raw.anchor)) / 86400000) * 86400000;
const DAY_SHIFT = Math.round(SHIFT / 86400000);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const DMY = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const dmy = (d) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
function shift(v) {
  if (Array.isArray(v)) return v.map(shift);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x)]));
  if (typeof v === 'string' && ISO.test(v)) return new Date(Date.parse(v) + SHIFT).toISOString();
  if (typeof v === 'string' && DAY_SHIFT && DMY.test(v)) {
    const [, d, m, y] = v.match(DMY);
    return dmy(new Date(Date.UTC(+y, +m - 1, +d) + DAY_SHIFT * 86400000));
  }
  return v;
}
const S = shift(raw);
// target: behave like the fixed backend in PRD-ECHO-11 (every row gets a final status).
// live: reproduce today's live gaps (unanswered rows stay "dialled" for ever).
const MODE = process.env.MOCK_BEHAVIOUR === 'live' ? 'live' : 'target';
if (MODE === 'target') {
  const callsById = Object.fromEntries(S.calls.map((c) => [c.call_id, c]));
  for (const c of S.campaigns) for (const r of c.contacts) {
    const f = r.final; if (!f) continue;
    // Every dial gets the Ozonetel callback it would really have produced, mapped by Echo's rules.
    r.attempts_detail = planAttempts({ seed: `${c.campaign_id}:${r.primary_id}`, final: f, dispatchedAt: r.dispatched_at || c.created_at });
    const call = r.call_id && callsById[r.call_id];
    const last = r.attempts_detail[r.attempts_detail.length - 1];
    if (call && last?.stream) alignToCall(last, call);
    const m = last?.mapped;
    const status = f.status === 'completed' ? 'completed' : f.status;
    Object.assign(r, { status, call_result: f.status === 'completed' ? (m?.result || f.result || 'conversation') : null,
      reason: f.status === 'completed' ? (m?.reason || null) : (f.status === 'retry_exhausted' || f.status === 'retry_scheduled' ? m?.reason || f.reason : m?.reason || f.reason || null),
      attempts: r.attempts_detail.length || (f.attempts ?? 0) });
    if (f.status === 'retry_exhausted' && m) Object.assign(r, { last_attempt_status: m.status, last_attempt_reason: m.reason });
    if (f.status === 'retry_scheduled') r.next_attempt_at = new Date(Date.now() + f.next_attempt_in_min * 60000).toISOString();
  }
}
// Talk time for a connected attempt comes from Echo's own stream, i.e. the call record.
function alignToCall(att, call) {
  const talk = Math.round(call.duration_seconds || att.talk_seconds);
  const hms = (x) => [Math.floor(x / 3600), Math.floor((x % 3600) / 60), x % 60].map((v) => String(v).padStart(2, '0')).join(':');
  att.talk_seconds = talk;
  att.stream.caller_turns = (call.events || []).filter((e) => e.kind === 'USER_TURN').length;
  att.stream.agent_turns = (call.events || []).filter((e) => e.kind === 'AGENT_TURN').length;
  Object.assign(att.provider, { TalkTime: hms(talk), CallDuration: hms(talk), Duration: hms(talk + att.ring_seconds) });
  att.call_id = call.call_id;
  att.stream.agent_finished = (call.events || []).some((e) => e.kind === 'TOOL_CALL' && e.tool === 'submit_call_outputs');
  reOutcome(att);
}

const agents = S.agents;
// Workspaces: Moglix (existing data) and the PI Industries pilot (ECHO-206: PI buyers sign in to their own workspace).
for (const x of [...S.agents, ...S.campaigns, ...S.calls]) x.org_id ||= 'org_moglix';
{
  const pi = piCampaign(new Date().toISOString(), randomUUID().slice(0, 8));
  S.agents.push(piAgent(new Date(Date.now() - 2 * 86400000).toISOString()));
  S.campaigns.push(pi.campaign); S.calls.push(...pi.calls);
}
// A team sheet sent through Clarix whose rows share calls: the same rows, calls and answers the Clarix mock shows.
{
  const t = trackerCampaign(new Date().toISOString());
  S.agents.push(trackerAgent(new Date(Date.now() - 2 * 86400000).toISOString()));
  S.campaigns.push(t.campaign); S.calls.push(...t.calls);
}
// Upgrade Saaniya3.0 -> Saaniya v3 Single-Row-Single-Call (OMT Overall A..AP -> AQ..BB) and equip Clarix Saniya with OMT converters + enrichment.
applySaaniyaV3(S.agents);
// Target backend fields: who changed an agent last and when it last reached Clarix.
for (const a of agents) {
  agentDefaults(a);
  a.description ||= /rfx/i.test(a.label)
    ? 'Reminds suppliers to submit pending RFX quotations on time'
    : /english/i.test(a.label)
      ? 'Follows up in English with suppliers on open purchase orders and dispatch ETA'
      : /pii|clarix|tracking/i.test(a.label)
        ? 'Confirms supplier order acceptance, dispatch dates, and updates live sheet statuses'
        : 'Follows up with suppliers on open purchase orders to confirm acceptance and dispatch ETA';
  a.updated_at ||= a.created_at;
  a.updated_by ||= S.operators[0];
  if (a.sync_status === 'synced') a.synced_at ||= a.updated_at;
}
const campaigns = S.campaigns;
const calls = S.calls;
// Follow ups demo data: a few not reached contacts end as Blocked, Rejected or with every try used.
if (MODE === 'target') {
  const pool = S.campaigns.filter((c) => c.org_id === 'org_moglix').flatMap((c) => c.contacts.filter((r) => ['no_answer', 'busy', 'unreachable'].includes(contactOutcome(r)) && r.status !== 'retry_scheduled').map((r) => [c, r]));
  const set = (r, outcome, cust) => { const last = (r.attempts_detail || []).slice(-1)[0]; if (!last) return; last.outcome = outcome; Object.assign(last.provider || {}, { Status: 'NotAnswered', CustomerStatus: cust, DialStatus: 'not_answered' }); Object.assign(r, { status: outcome, reason: null, next_attempt_at: null }); };
  pool.slice(0, 4).forEach(([, r]) => set(r, 'blocked', 'DND'));
  pool.slice(4, 6).forEach(([, r]) => set(r, 'rejected', 'Rejected'));
  pool.slice(6).filter(([, r]) => (r.attempts_detail || []).length >= 3).slice(0, 5).forEach(([, r]) => { if (r.status !== 'retry_exhausted') Object.assign(r, { status: 'retry_exhausted', last_attempt_status: 'no_answer', last_attempt_reason: r.reason || 'no_answer', next_attempt_at: null }); });
  // Input layer demo data: a few rows carry the kind of mistakes real uploads have (a date the other way round, a one off value, a cut short text).
  S.campaigns.filter((c) => c.org_id === 'org_moglix').slice(0, 4).forEach((c, ci) => c.contacts.forEach((r, i) => { const x = r.context; if (!x) return;
    if (x.target_dispatch_date && i % 7 === 2) { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(x.target_dispatch_date); if (m && Number(m[1]) > 12) x.target_dispatch_date = `${m[2]}/${m[1]}/${m[3]}`; }
    if (x.plant_name && ci === 0 && i % 11 === 4) x.plant_name = r.name || x.plant_name;
    if (x.item_details && i % 13 === 5) x.item_details = String(x.item_details).slice(0, 4); }));
  const first = pool[0]?.[1]; if (first) first.follow_up = { state: 'open', reason: 'blocked', owner: 'admin@example.com', notes: [{ text: 'Called from my phone. They will save our number and allow calls from tomorrow.', by: 'admin@example.com', at: new Date(Date.now() - 3 * 3600000).toISOString() }] };
}

const analyses = {};
let liveCall = null;

const ORG = { org_id: 'org_moglix', org_name: 'Moglix', role: 'org_admin' };
const ORGS = [ORG, PI_ORG];
const users = [
  { user_id: 'u_admin', email: 'admin@example.com', role: 'org_admin', agent_admin: true, platform_admin: true, org_id: '*' },
  { user_id: 'u_rushil', email: 'rushil.kaul@moglix.com', role: 'org_admin', agent_admin: true, platform_admin: true, org_id: '*' },
  ...S.operators.map((email, i) => ({ user_id: `u_op${i + 1}`, email, role: i < 2 ? 'campaign_manager' : 'user', agent_admin: false, platform_admin: false, org_id: 'org_moglix' })),
  ...PI_USERS,
];
const groups = [
  { group_id: 'g_proc', org_id: ORG.org_id, name: 'Procurement ops', created_by: 'u_admin', member_ids: ['u_op1', 'u_op2', 'u_op3'], agent_keys: ['saaniya3_0_post_po_acceptance', 'saniya_post_po_clarix', 'post_po_agent_saniya'], description: 'Manages daily Post-PO supplier acceptance & dispatch campaigns' },
  { group_id: 'g_rfx', org_id: ORG.org_id, name: 'RFX desk', created_by: 'u_admin', member_ids: ['u_op4'], agent_keys: ['priya_rfx_testing'], description: 'Handles quotation follow-up & RFX response campaigns' },
  { group_id: 'g_pi_pkg', org_id: PI_ORG.org_id, name: 'Packaging procurement', created_by: 'u_admin', member_ids: PI_USERS.map((u) => u.user_id), agent_keys: ['pi_packaging_followup'], description: 'PI Industries packaging supplier dispatch follow-up team' },
];
let signedInEmail = 'admin@example.com';

// ── Granular RBAC presets, per-user scopes & audit log per workspace ──────────
const RBAC_PRESETS = [
  {
    id: 'org_owner',
    label: 'Org Owner',
    legacy_role: 'org_admin',
    agent_admin: true,
    summary: 'Full workspace control including billing, security, compliance & team access.',
    default_pii: true,
    permissions: {
      overview: ['view', 'edit_stats'], metrics: ['view', 'quality'], console: ['call', 'voice_settings'],
      calls: ['view', 'recording', 'view_pii', 'export', 'edit_outcome'],
      agents: ['view', 'edit_script', 'edit_integrations', 'publish', 'delete'],
      campaigns: ['view', 'create', 'run', 'download', 'delete'],
      action_needed: ['view', 'resolve', 'assign'],
      team: ['view', 'invite', 'manage_roles', 'audit'],
      settings: ['telephony', 'compliance', 'dnc', 'billing'],
    },
  },
  {
    id: 'ops_admin',
    label: 'Operations Admin',
    legacy_role: 'org_admin',
    agent_admin: true,
    summary: 'Manages team members, agents, campaigns, telephony & DNC (no billing purchases).',
    default_pii: true,
    permissions: {
      overview: ['view', 'edit_stats'], metrics: ['view', 'quality'], console: ['call', 'voice_settings'],
      calls: ['view', 'recording', 'view_pii', 'export', 'edit_outcome'],
      agents: ['view', 'edit_script', 'edit_integrations', 'publish', 'delete'],
      campaigns: ['view', 'create', 'run', 'download', 'delete'],
      action_needed: ['view', 'resolve', 'assign'],
      team: ['view', 'invite', 'manage_roles', 'audit'],
      settings: ['telephony', 'compliance', 'dnc'],
    },
  },
  {
    id: 'agent_designer',
    label: 'Agent Designer',
    legacy_role: 'campaign_manager',
    agent_admin: true,
    summary: 'Edits agent script, pre-call inputs, goals & tests; Tools, webhooks & live publish can be granted separately.',
    default_pii: false,
    permissions: {
      overview: ['view'], metrics: ['view', 'quality'], console: ['call'],
      calls: ['view', 'recording'],
      agents: ['view', 'edit_script'],
      campaigns: ['view'],
      action_needed: ['view'],
      team: [],
      settings: [],
    },
  },
  {
    id: 'campaign_manager',
    label: 'Campaign Manager',
    legacy_role: 'campaign_manager',
    agent_admin: false,
    summary: 'Uploads spreadsheets, runs/pauses/stops campaigns in their groups, uses Call Console & works Action needed.',
    default_pii: true,
    permissions: {
      overview: ['view'], metrics: ['view'], console: ['call'],
      calls: ['view', 'recording', 'view_pii', 'export', 'edit_outcome'],
      agents: ['view'],
      campaigns: ['view', 'create', 'run', 'download'],
      action_needed: ['view', 'resolve', 'assign'],
      team: [],
      settings: [],
    },
  },
  {
    id: 'followup_specialist',
    label: 'Follow-up Specialist',
    legacy_role: 'campaign_manager',
    agent_admin: false,
    summary: 'Works the Action needed queue, listens to call recordings, fixes phone numbers & updates outcomes.',
    default_pii: true,
    permissions: {
      overview: ['view'], metrics: [], console: [],
      calls: ['view', 'recording', 'view_pii', 'edit_outcome'],
      agents: [],
      campaigns: ['view'],
      action_needed: ['view', 'resolve'],
      team: [],
      settings: [],
    },
  },
  {
    id: 'billing_admin',
    label: 'Billing Admin',
    legacy_role: 'user',
    agent_admin: false,
    summary: 'Manages workspace minutes/credits balance, top-up packs, auto-top-up, caps & phone numbers.',
    default_pii: false,
    permissions: {
      overview: ['view'], metrics: [], console: [],
      calls: [],
      agents: [],
      campaigns: [],
      action_needed: [],
      team: ['audit'],
      settings: ['billing'],
    },
  },
  {
    id: 'viewer',
    label: 'Viewer / Auditor',
    legacy_role: 'user',
    agent_admin: false,
    summary: 'Read-only access to dashboards, call summaries & audit view. Phone numbers masked and exports disabled.',
    default_pii: false,
    permissions: {
      overview: ['view'], metrics: ['view'], console: [],
      calls: ['view'],
      agents: [],
      campaigns: ['view'],
      action_needed: ['view'],
      team: [],
      settings: [],
    },
  },
];

const ORG_RBAC = new Map();
function rbacStore(org = 'org_moglix') {
  const k = org || 'org_moglix';
  if (!ORG_RBAC.has(k)) {
    ORG_RBAC.set(k, {
      custom_roles: [],
      user_meta: new Map(),
      audit: [
        { id: `aud_${k}_1`, at: new Date(Date.now() - 3 * 3600e3).toISOString(), actor: 'admin@example.com', action: 'Initialized workspace access policy', target: k },
      ],
    });
  }
  return ORG_RBAC.get(k);
}
function defaultPresetForUser(u) {
  if (!u) return 'viewer';
  if (u.platform_admin || u.role === 'org_admin') return u.user_id === 'u_admin' || u.user_id === 'u_rushil' ? 'org_owner' : 'ops_admin';
  if (u.agent_admin) return 'agent_designer';
  if (u.role === 'campaign_manager') return 'campaign_manager';
  return 'viewer';
}
function userMetaFor(org, u) {
  if (!u) return { role_preset: 'viewer', scope: { type: 'all', group_ids: [], agent_keys: [] }, view_pii: false, status: 'active' };
  const store = rbacStore(org);
  if (!store.user_meta.has(u.user_id)) {
    const presetId = u.role_preset || defaultPresetForUser(u);
    const preset = RBAC_PRESETS.find((r) => r.id === presetId) || RBAC_PRESETS[RBAC_PRESETS.length - 1];
    const memberGroups = groups.filter((g) => g.org_id === org && g.member_ids.includes(u.user_id)).map((g) => g.group_id);
    const localPart = String(u.email || '').split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    store.user_meta.set(u.user_id, {
      display_name: u.display_name || localPart || 'Member',
      role_preset: presetId,
      scope: u.role === 'org_admin' || u.platform_admin ? { type: 'all', group_ids: [], agent_keys: [] } : { type: memberGroups.length ? 'groups' : 'all', group_ids: memberGroups, agent_keys: [] },
      view_pii: u.view_pii !== undefined ? !!u.view_pii : !!preset.default_pii,
      status: u.status || 'active',
      invited_at: u.invited_at || null,
      invite_link: u.invite_link || null,
      last_active_at: new Date(Date.now() - 1800e3).toISOString(),
    });
  }
  return store.user_meta.get(u.user_id);
}
function recordRbacAudit(org, actor, action, target = '') {
  const s = rbacStore(org);
  s.audit.unshift({ id: `aud_${randomUUID().slice(0, 8)}`, at: nowIso(), actor: actor || signedInEmail, action, target });
  if (s.audit.length > 200) s.audit.length = 200;
}
function resolvedRolePerms(org, presetId) {
  const s = rbacStore(org);
  return RBAC_PRESETS.find((r) => r.id === presetId) || s.custom_roles.find((r) => r.id === presetId) || RBAC_PRESETS[RBAC_PRESETS.length - 1];
}
function orgUsersEnriched(org) {
  return users.filter((u) => u.org_id === org || u.org_id === '*').map((u) => ({
    ...u,
    ...userMetaFor(org, u),
    is_support: !!u.platform_admin,
  }));
}
function userCanSeeCampaign(org, c) {
  const u = me();
  if (!u || u.platform_admin || u.org_id === '*') return true;
  if (u.org_id !== org) return false;
  if (u.role === 'org_admin') return true;
  const meta = userMetaFor(org, u);
  const sc = meta.scope || { type: 'all', group_ids: [], agent_keys: [] };
  if (sc.type === 'agents' && Array.isArray(sc.agent_keys) && sc.agent_keys.length) {
    return sc.agent_keys.includes(c.agent);
  }
  if (sc.type === 'groups' && Array.isArray(sc.group_ids) && sc.group_ids.length) {
    const allowedGroups = groups.filter((g) => g.org_id === org && sc.group_ids.includes(g.group_id));
    const allowedAgents = new Set(allowedGroups.flatMap((g) => g.agent_keys || []));
    const allowedMembers = new Set(allowedGroups.flatMap((g) => g.member_ids || []));
    const creatorId = users.find((x) => x.email.toLowerCase() === String(c.created_by || '').toLowerCase())?.user_id;
    return c.created_by === u.email || allowedAgents.has(c.agent) || (creatorId && allowedMembers.has(creatorId));
  }
  return true;
}

// ── Agent settings added by PRD-ECHO-19 ──────────────────────────────────────
// input_plan: how rows of a file become calls. retry: tries, gap and which outcomes to retry.
// sync_target: where results go. references, lookups: data the agent can use.
function kbIdFor(key) {
  let h = 2166136261;
  const s = String(key || 'agent');
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return 'know_' + (h >>> 0).toString(16).padStart(8, '0') + 'a3a';
}
function agentDefaults(a) {
  a.input_plan ||= { mode: 'row', group_by: '', call_columns: [], row_columns: [], order_by: '', order_dir: 'asc', max_rows: 8, overflow: 'split', answers_key: '' };
  a.retry ||= structuredClone(DEFAULT_RETRY);
  a.sync_target ||= a.synced_platform ? { type: a.synced_platform, url: '' } : { type: 'none', url: '' };
  a.references ||= [];
  a.kb ||= {
    id: kbIdFor(a.key),
    name: String(a.label || a.key || 'Knowledge base').replace(/\s*-\s*/, ' · ').slice(0, 44),
    status: 'ready',
    usage_30d: {
      files: a.references.filter((r) => (r.kind || 'file') === 'file').length,
      texts: a.references.filter((r) => r.kind === 'text').length,
      urls: a.references.filter((r) => r.kind === 'url').length,
    },
  };
  a.pii_config ||= { inherit: true, categories: ['credit_card', 'bank_account', 'password', 'pin'] };
  a.guardrails ||= { inherit: true, input: ['jailbreaking'], output: ['harassment', 'self_harm', 'sexual_exploitation', 'violence', 'child_safety'] };
  a.lookups ||= [];
  a.goals ||= [];
  a.goal_config ||= defaultGoalConfig(a);
  a.optional_tools ||= [];
  // Per-tool reliability (ECH-149): timeouts, spoken wait, lookup retries. Lookups may retry; writes stay 0.
  a.tool_policy ||= { timeout_s: 6, wait_line: 'One moment.', retry_lookups: 1, tools: {} };
  a.tool_functions ||= [
    {
      id: 'fn_builtin_end_call',
      kind: 'builtin',
      builtin_type: 'end_call',
      enabled: true,
      name: 'end_call',
      description: 'End the call after the goodbye has been spoken, or on a clear voicemail/IVR before any person spoke.',
      sip_headers: [{ key: '', value: '' }],
      talk_while_waiting: false,
    },
    {
      id: 'fn_custom_po_status',
      kind: 'custom',
      enabled: true,
      name: 'check_po_dispatch_status',
      description: 'Fetch latest dispatch gatepass & ASN status from ERP during the call before confirming balances.',
      method: 'POST',
      url: 'https://api.erp.example.com/v1/po/dispatch-status',
      timeout_s: 15,
      max_retries: 1,
      headers: [{ key: 'Authorization', value: 'Bearer {{erp_api_key}}' }],
      query_params: [{ key: 'org', value: '{{plant}}' }],
      input_mode: 'form',
      payload_args_only: false,
      input_fields: [
        { name: 'po_number', type: 'string', description: 'Purchase order reference such as {{po_number}}', required: true },
        { name: 'supplier_code', type: 'string', description: 'Supplier code from sheet row', required: false },
      ],
      output_mappings: [{ path: 'data.asn_number', variable: 'asn_number' }],
      execution_mode: 'wait',
      talk_while_waiting: true,
      play_typing_sound: false,
    },
  ];
  a.code_tools ||= [
    {
      id: 'code_calc_eta',
      name: 'compute_dispatch_eta',
      description: 'Compute transit ETA days from promised plant & carrier SLA.',
      code: 'const res = await fetch("https://api.example.com/po/" + (dv.po_number || "PO-101"));\nconst data = await res.json();\nconsole.log("Checked PO status for", dv.supplier_name);\nreturn { result: data.status || "ready", dispatch_window: "48h" };',
      timeout_s: 30,
      execution_mode: 'wait',
      talk_while_waiting: true,
      play_typing_sound: false,
      store_fields: [{ path: 'dispatch_window', variable: 'dispatch_sla' }],
    },
  ];
  a.webhook ||= {
    url: '',
    timeout_s: 5,
    events: ['call_started', 'call_ended', 'call_analyzed'],
  };
  const isPi = (a.org_id || 'org_moglix') === 'org_pi';
  const brandShort = isPi ? 'PI Industries' : 'Moglix';
  const tplPrefix = isPi ? 'pi' : 'moglix';
  a.mcps ||= [
    {
      id: 'mcp_erp_orders',
      name: 'ERP Order MCP',
      url: 'https://mcp.erp.example.com/sse',
      timeout_ms: 10000,
      headers: [{ key: 'Authorization', value: 'Bearer {{mcp_token}}' }],
      query_params: [{ key: 'tenant', value: isPi ? 'pi_industries' : 'moglix' }],
    },
  ];
  a.whatsapp ||= {
    enabled: true,
    provider: 'kaleyra',
    sid: 'HXIN1748290184IN',
    sender_number: isPi ? '+91 80 0000 0201' : '+91 80 4718 2290',
    phone_field: (a.input_variables || []).find((v) => v.type === 'phone')?.key || 'phone_number',
    delay_seconds: 0,
    triggers: [
      { id: 'wa_completed', when: 'completed', label: 'Call completed', enabled: true, template_name: `${tplPrefix}_dispatch_confirmation_v2`, body: `Namaste {{supplier_name}}, thank you for speaking with ${brandShort}. Call outcome: {{call_result}}. {{detailed_remarks}}` },
      { id: 'wa_callback', when: 'callback_requested', label: 'Callback requested', enabled: true, template_name: `${tplPrefix}_callback_slot_v1`, body: 'Namaste {{supplier_name}}, as requested on our call, please reply here with your convenient callback time or ready dispatch dates.' },
      { id: 'wa_missed', when: 'not_reached', label: 'No answer / unreachable', enabled: false, template_name: `${tplPrefix}_missed_call_followup_v1`, body: `Namaste {{supplier_name}}, we tried calling you regarding pending ${isPi ? 'packaging ' : ''}PO dispatch schedule. Please reply with your dispatch plan.` },
    ],
  };
  if (!a.engine || !String(a.engine.s2s || a.engine.stt || '').includes('-')) a.engine = { preset: 'balanced', mode: 'pipeline', stt: 'saaras-v4', stt_fallback: 'soniox-stt-rt-v5', llm: 'gpt-6-luna', fallback: 'deepseek-v4.1-flash', tts: 'bulbul-v3', tts_fallback: 'sonic-3.6', realtime_alt: 'gemini-3.8-live', turn_detector: 'livekit', voice: 'anushka (female)' };
  a.data_enrichment ||= {
    enabled: false,
    mode: 'single',
    lookup_key: (a.input_variables || [])[0]?.key || 'supplier_code',
    webhook_url: 'https://erp.example.com/api/echo/enrich',
    method: 'POST',
    auth_header: '',
    common_fields: ['phone_number', 'supplier_name', 'email'],
    fanout_field: 'spocs',
    fanout_fields: ['spoc_name', 'spoc_phone', 'spoc_email'],
    sample_lookup_value: 'SUP-10482',
  };
  a.enrichment_ids ||= a.data_enrichment.enabled ? ['enr_supplier_contact'] : [];
  a.converters ||= {
    input: { mode: 'none', preset: '', webhook_url: '', note: '' },
    output: { mode: 'none', preset: '', webhook_url: '', note: '' },
  };
  return a;
}
const ENRICHMENT_STORE = new Map();
function enrichmentsForOrg(org = 'org_moglix') {
  if (!ENRICHMENT_STORE.has(org)) {
    ENRICHMENT_STORE.set(org, [
      {
        id: 'enr_supplier_contact',
        org_id: org,
        builtin: true,
        name: 'Supplier Contact Lookup (1:1)',
        description: 'Look up contact phone, contact name, and email from supplier_id.',
        enabled: true,
        mode: 'single',
        lookup_key: 'supplier_id',
        webhook_url: 'https://erp.example.com/api/echo/enrich-supplier',
        method: 'POST',
        auth_header: '',
        common_fields: ['contact_phone', 'contact_name', 'email'],
        fanout_field: 'spocs',
        fanout_fields: [],
        sample_lookup_value: '20105',
      },
      {
        id: 'enr_plant_spocs',
        org_id: org,
        builtin: true,
        name: 'Plant KAM + 4 SPOCs Fan-out (1:N)',
        description: 'Resolve common KAM & plant metadata plus 4 SPOC calls per uploaded plant_id.',
        enabled: true,
        mode: 'fanout',
        lookup_key: 'plant_id',
        webhook_url: 'https://erp.example.com/api/echo/enrich-plant',
        method: 'POST',
        auth_header: '',
        common_fields: ['kam_name', 'plant_name'],
        fanout_field: 'spocs',
        fanout_fields: ['spoc_name', 'spoc_phone', 'spoc_email'],
        sample_lookup_value: 'PLT-GUJ-04',
      },
      {
        id: 'enr_po_erp_details',
        org_id: org,
        builtin: true,
        name: 'ERP PO & Buyer Details (1:1)',
        description: 'Fetch buyer name, receiving plant, and credit terms from po_number.',
        enabled: true,
        mode: 'single',
        lookup_key: 'po_number',
        webhook_url: 'https://erp.example.com/api/echo/enrich-po',
        method: 'POST',
        auth_header: '',
        common_fields: ['buyer_name', 'plant_name', 'payment_terms'],
        fanout_field: 'spocs',
        fanout_fields: [],
        sample_lookup_value: '4500031001',
      },
    ]);
  }
  return ENRICHMENT_STORE.get(org);
}
function agentEnrichments(a) {
  const orgList = enrichmentsForOrg(a?.org_id || 'org_moglix');
  const ids = Array.isArray(a?.enrichment_ids) ? a.enrichment_ids : [];
  const resolved = ids.map((id) => orgList.find((e) => e.id === id)).filter(Boolean);
  if (resolved.length) return resolved;
  return a?.data_enrichment?.enabled ? [a.data_enrichment] : [];
}
const planOf = (a) => ({ mode: 'row', max_rows: 8, overflow: 'split', order_dir: 'asc', call_columns: [], row_columns: [], ...(a?.input_plan || {}) });

// ── Reference data ───────────────────────────────────────────────────────────
const PROVIDERS = [{ key: 'gemini', label: 'Gemini' }, { key: 'grok', label: 'Grok' }];
const VOICES = {
  gemini: [['Kore', 'female'], ['Aoede', 'female'], ['Leda', 'female'], ['Zephyr', 'female'], ['Puck', 'male'], ['Charon', 'male'], ['Fenrir', 'male'], ['Orus', 'male']],
  grok: [['Ara', 'female'], ['Eve', 'female'], ['Leo', 'male'], ['Rex', 'male'], ['Sal', 'neutral']],
};
// Telephony routes belong to a workspace (ECHO-217): an agent can only use its own workspace's lines.
const OZN_CAMPAIGNS = [
  { name: 'PAAS_postpo', type: 'IVR', did: '08000000101', org_id: 'org_moglix' },
  { name: 'RFX_reminder', type: 'IVR', did: '08000000102', org_id: 'org_moglix' },
  { name: 'PAAS_followup', type: 'Progressive', did: '08000000103', org_id: 'org_moglix' },
  PI_ROUTE,
];
const PLACEHOLDERS = [
  { token: '{{current_date}}', name: 'current_date', label: 'Today', description: 'Date of the call, filled in when the call starts' },
  { token: '{{current_time}}', name: 'current_time', label: 'Time now', description: 'Local time when the call starts' },
  { token: '{{current_day}}', name: 'current_day', label: 'Weekday', description: 'Day of the week when the call starts' },
  { token: '{{current_weekday}}', name: 'current_weekday', label: 'Weekday (full)', description: 'Full weekday name when the call starts (e.g. Wednesday)' },
];

// Models Echo can run (speech to speech, or listen, think, speak), each with its own voices.
const ENGINES = {
  // Four presets from the voice preset sheet (Echo-Technical-Analysis, Voice_Presets). Each stage has a
  // primary and a fallback; metrics are published figures only (re-researched 5 Oct 2026), estimates say so.
  presets: [
    { key: 'balanced', label: 'Balanced', sub: 'Default for new agents', meta: 'Best accuracy and a natural Indian voice at a sensible cost',
      engine: { mode: 'pipeline', stt: 'saaras-v4', stt_fallback: 'soniox-stt-rt-v5', llm: 'gpt-6-luna', fallback: 'deepseek-v4.1-flash', tts: 'bulbul-v3', tts_fallback: 'sonic-3.6', realtime_alt: 'gemini-3.8-live', turn_detector: 'livekit' },
      metrics: { latency: 'About 1.0 s end to end (estimate): Saaras V4 under 150 ms, Bulbul v3 under 250 ms; GPT-6 Luna first token not published, measure in the pilot', humanness: 'Bulbul v3 first in a blind 8 kHz telephony test across 11 Indian languages (Sarvam study)', intelligence: 'GPT-6 Luna 38 on the AA Intelligence Index; backup DeepSeek V4.1 Flash 39 (0.94 s first token)', accuracy: 'Saaras V4 lowest WER on IndicContextEval; Soniox backup best streaming Hindi CER (7.4%)', cost: '$0.020 per call min (Rs 1.76)' } },
    { key: 'intelligence', label: 'High intelligence', sub: 'Hard conversations', meta: 'Disputes, negotiation, many orders or lines on one call',
      engine: { mode: 'pipeline', stt: 'saaras-v4', stt_fallback: 'soniox-stt-rt-v5', llm: 'claude-sonnet-5', fallback: 'gpt-6-sol', tts: 'eleven-v4', tts_fallback: 'sonic-3.6', realtime_alt: 'gemini-3.8-live-thinking', turn_detector: 'livekit' },
      metrics: { latency: 'About 1.4 to 1.8 s (estimate); Sonnet 5 first token 0.68 s; cover with a short acknowledgement', humanness: 'Eleven v4 #1 on the AA Provider Voice Arena (Elo 1321); Sonic 3.6 backup Elo 1278', intelligence: 'Claude Sonnet 5 38 (max); backup GPT-6 Sol 34 (low) to 43 (high)', accuracy: 'Saaras V4 as Balanced', cost: '$0.062 per call min (Rs 5.43)' } },
    { key: 'fast', label: 'Ultra fast', sub: 'Lowest delay', meta: 'Feels like a person on the line',
      engine: { mode: 'pipeline', stt: 'scribe-v2-realtime', stt_fallback: 'flux-multilingual', llm: 'mercury-voice', fallback: 'gpt-oss-120b-groq', tts: 'falcon-2', tts_fallback: 'eleven-v4-turbo', realtime_alt: 'grok-voice-think-fast-2', turn_detector: 'krisp-v3' },
      metrics: { latency: 'About 0.6 to 0.8 s (estimate): Scribe v2 Realtime 128 ms, Mercury Voice 320 ms first token, Falcon 2 under 100 ms', humanness: 'No independent score for Falcon 2; Eleven v4 Turbo backup', intelligence: 'Mercury Voice has no published index; backup gpt-oss-120b 12 (0.71 s first token)', accuracy: 'Scribe v2 Realtime 5.1% WER (Coval); Flux Multilingual backup covers Hindi', cost: '$0.014 per call min (Rs 1.23)' } },
    { key: 'saver', label: 'Cost saver', sub: 'High volume, simple calls', meta: 'Reminders, notifications, surveys',
      engine: { mode: 'pipeline', stt: 'soniox-stt-rt-v5', stt_fallback: 'saaras-v4', llm: 'gpt-6-luna', fallback: 'gpt-oss-120b-groq', tts: 'falcon-2', tts_fallback: 'gemini-3.8-flash-lite-tts', realtime_alt: '', turn_detector: 'off' },
      metrics: { latency: 'About 1.0 to 1.3 s (estimate)', humanness: 'Falcon 2 not independently scored; Gemini 3.8 Flash TTS (sibling) Elo 1275', intelligence: 'GPT-6 Luna 38; backup gpt-oss-120b 12', accuracy: 'Soniox 1.27% English WER, 7.4% Hindi CER streaming', cost: '$0.008 per call min (Rs 0.73)' } },
    { key: 'custom', label: 'Custom', sub: 'Pick each model', meta: 'For teams comparing models', engine: {} },
  ],
  turn_detectors: [
    { id: 'livekit', label: 'LiveKit turn detector', note: 'Open source; Hindi 99.4% true positive; about 25 ms per check' },
    { id: 'krisp-v3', label: 'Krisp Turn v3', note: 'Multilingual, from audio alone; no published latency in ms' },
    { id: 'off', label: 'Off: use the model', note: "Relies on the voice model's own end of turn detection" },
  ],
  voice_meta: {
    'Kore': { desc: 'Warm', recommended: true },
    'Aoede': { desc: 'Clear' },
    'Leda': { desc: 'Calm' },
    'Zephyr': { desc: 'Bright' },
    'Puck': { desc: 'Lively' },
    'Charon': { desc: 'Deep' },
    'Fenrir': { desc: 'Firm' },
    'Orus': { desc: 'Steady' },
    'marin': { desc: 'Natural', recommended: true },
    'cedar': { desc: 'Warm' },
    'alloy': { desc: 'Neutral' },
    'ash': { desc: 'Crisp' },
    'ballad': { desc: 'Smooth' },
    'coral': { desc: 'Friendly' },
    'sage': { desc: 'Calm' },
    'shimmer': { desc: 'Bright' },
    'verse': { desc: 'Polished' },
    'Ara': { desc: 'Warm', recommended: true },
    'Eve': { desc: 'Crisp' },
    'Leo': { desc: 'Steady' },
    'Rex': { desc: 'Deep' },
    'Sal': { desc: 'Calm' },
    'tiffany': { desc: 'Clear', recommended: true },
    'matthew': { desc: 'Steady' },
    'amy': { desc: 'Warm' },
    'anushka': { desc: 'Warm', recommended: true },
    'anushka (female)': { desc: 'Warm', recommended: true },
    'manisha': { desc: 'Clear' },
    'manisha (female)': { desc: 'Clear' },
    'vidya': { desc: 'Calm' },
    'vidya (female)': { desc: 'Calm' },
    'arya': { desc: 'Bright' },
    'arya (female)': { desc: 'Bright' },
    'abhilash': { desc: 'Steady' },
    'abhilash (male)': { desc: 'Steady' },
    'karun': { desc: 'Deep' },
    'karun (male)': { desc: 'Deep' },
    'hitesh': { desc: 'Crisp' },
    'hitesh (male)': { desc: 'Crisp' },
    'thalia': { desc: 'Warm', recommended: true },
    'andromeda': { desc: 'Clear' },
    'helena': { desc: 'Calm' },
    'apollo': { desc: 'Deep' },
    'arcas': { desc: 'Steady' },
    'en-IN-NeerjaNeural': { desc: 'Warm', recommended: true },
    'en-IN-PrabhatNeural': { desc: 'Clear' },
    'hi-IN-SwaraNeural': { desc: 'Natural', recommended: true },
    'Model default': { desc: 'Default', recommended: true },
    'Voice from your ElevenLabs library': { desc: 'Custom', recommended: true },
    'Voice from your Cartesia library': { desc: 'Custom', recommended: true },
    'Voice from your Murf library': { desc: 'Custom', recommended: true },
  },
  s2s: [
    { id: 'gemini-live-2.5-flash', label: 'Gemini 2.5 Flash Live', vendor: 'Google', latency_ms: 580, cost_per_min: 0.048, voices: ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Puck', 'Charon', 'Fenrir', 'Orus'] },
    { id: 'gpt-realtime', label: 'GPT Realtime', vendor: 'OpenAI', latency_ms: 620, cost_per_min: 0.115, voices: ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'sage', 'shimmer', 'verse'] },
    { id: 'grok-voice', label: 'Grok Voice', vendor: 'xAI', latency_ms: 540, cost_per_min: 0.055, voices: ['Ara', 'Eve', 'Leo', 'Rex', 'Sal'] },
    { id: 'gpt-realtime-mini', label: 'GPT Realtime mini', vendor: 'OpenAI', latency_ms: 480, cost_per_min: 0.045, voices: ['marin', 'cedar', 'alloy', 'coral', 'sage'] },
    { id: 'nova-sonic', label: 'Nova Sonic', vendor: 'Amazon', latency_ms: 690, cost_per_min: 0.036, voices: ['tiffany', 'matthew', 'amy'] },
    { id: 'ultravox-v0.5', label: 'Ultravox 0.5', vendor: 'Fixie', latency_ms: 520, cost_per_min: 0.050, voices: ['Model default'] },
    { id: 'gemini-3.8-live', label: 'Gemini 3.8 Live', vendor: 'Google', latency_ms: 490, cost_per_min: 0.052, voices: ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Puck', 'Charon'] },
    { id: 'gemini-3.8-live-thinking', label: 'Gemini 3.8 Live Thinking', vendor: 'Google', latency_ms: 880, cost_per_min: 0.078, voices: ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Puck', 'Charon'] },
    { id: 'grok-voice-think-fast-2', label: 'Grok Voice Think Fast 2.0', vendor: 'xAI', latency_ms: 510, cost_per_min: 0.062, voices: ['Ara', 'Eve', 'Leo', 'Rex', 'Sal'] },
  ],
  stt: [
    { id: 'saarika-v2.5', label: 'Saarika v2.5', vendor: 'Sarvam', latency_ms: 170, cost_per_min: 0.005 },
    { id: 'nova-3', label: 'Nova-3', vendor: 'Deepgram', latency_ms: 140, cost_per_min: 0.007 },
    { id: 'chirp-3', label: 'Chirp 3', vendor: 'Google', latency_ms: 210, cost_per_min: 0.012 },
    { id: 'scribe-v1', label: 'Scribe v1', vendor: 'ElevenLabs', latency_ms: 180, cost_per_min: 0.009 },
    { id: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe', vendor: 'OpenAI', latency_ms: 230, cost_per_min: 0.006 },
    { id: 'nova-2', label: 'Nova-2', vendor: 'Deepgram', latency_ms: 155, cost_per_min: 0.006 },
    { id: 'universal-streaming', label: 'Universal Streaming', vendor: 'AssemblyAI', latency_ms: 190, cost_per_min: 0.005 },
    { id: 'azure-stt', label: 'Speech to Text', vendor: 'Microsoft Azure', latency_ms: 240, cost_per_min: 0.016 },
    { id: 'gladia-solaria', label: 'Solaria', vendor: 'Gladia', latency_ms: 185, cost_per_min: 0.010 },
    { id: 'saaras-v4', label: 'Saaras V4 (key terms)', vendor: 'Sarvam', latency_ms: 145, cost_per_min: 0.006 },
    { id: 'scribe-v2-realtime', label: 'Scribe v2 Realtime', vendor: 'ElevenLabs', latency_ms: 128, cost_per_min: 0.008 },
    { id: 'soniox-stt-rt-v5', label: 'stt-rt-v5', vendor: 'Soniox', latency_ms: 135, cost_per_min: 0.003 },
    { id: 'flux-multilingual', label: 'Flux Multilingual', vendor: 'Deepgram', latency_ms: 150, cost_per_min: 0.008 },
    { id: 'amazon-transcribe', label: 'Transcribe', vendor: 'Amazon', latency_ms: 280, cost_per_min: 0.024 },
  ],
  llm: [
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', vendor: 'Google', latency_ms: 420, cost_per_min: 0.007 },
    { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', vendor: 'Google', latency_ms: 310, cost_per_min: 0.003 },
    { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini', vendor: 'OpenAI', latency_ms: 490, cost_per_min: 0.008 },
    { id: 'claude-haiku-4.5', label: 'Claude Haiku 4.5', vendor: 'Anthropic', latency_ms: 450, cost_per_min: 0.014 },
    { id: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5', vendor: 'Anthropic', latency_ms: 710, cost_per_min: 0.042 },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', vendor: 'Google', latency_ms: 820, cost_per_min: 0.032 },
    { id: 'gpt-4.1', label: 'GPT-4.1', vendor: 'OpenAI', latency_ms: 690, cost_per_min: 0.036 },
    { id: 'gpt-4o-mini', label: 'GPT-4o mini', vendor: 'OpenAI', latency_ms: 460, cost_per_min: 0.006 },
    { id: 'llama-3.3-70b', label: 'Llama 3.3 70B', vendor: 'Groq', latency_ms: 290, cost_per_min: 0.006 },
    { id: 'sarvam-m', label: 'Sarvam-M', vendor: 'Sarvam', latency_ms: 380, cost_per_min: 0.004 },
    { id: 'claude-sonnet-5', label: 'Claude Sonnet 5 (low)', vendor: 'Anthropic', latency_ms: 680, cost_per_min: 0.044 },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', vendor: 'OpenAI', latency_ms: 480, cost_per_min: 0.011 },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', vendor: 'Google', latency_ms: 280, cost_per_min: 0.003 },
    { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', vendor: 'DeepSeek', latency_ms: 390, cost_per_min: 0.004 },
    { id: 'muse-glimmer-30b', label: 'Muse Glimmer-30B', vendor: 'Meta', latency_ms: 360, cost_per_min: 0.005 },
    { id: 'gpt-6-sol', label: 'GPT-6 Sol (low)', vendor: 'OpenAI', latency_ms: 640, cost_per_min: 0.028 },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', vendor: 'OpenAI', latency_ms: 510, cost_per_min: 0.014 },
    { id: 'gpt-oss-120b-groq', label: 'gpt-oss-120b', vendor: 'Groq', latency_ms: 340, cost_per_min: 0.004 },
    { id: 'mercury-voice', label: 'Mercury Voice', vendor: 'Inception', latency_ms: 320, cost_per_min: 0.007 },
  ],
  tts: [
    { id: 'bulbul-v2', label: 'Bulbul v2', vendor: 'Sarvam', latency_ms: 260, cost_per_min: 0.009, voices: ['anushka', 'manisha', 'vidya', 'arya', 'abhilash', 'karun', 'hitesh'] },
    { id: 'eleven-flash-v2.5', label: 'Flash v2.5', vendor: 'ElevenLabs', latency_ms: 135, cost_per_min: 0.028, voices: ['Voice from your ElevenLabs library'] },
    { id: 'sonic-2', label: 'Sonic 2', vendor: 'Cartesia', latency_ms: 120, cost_per_min: 0.018, voices: ['Voice from your Cartesia library'] },
    { id: 'chirp-3-hd', label: 'Chirp 3 HD', vendor: 'Google', latency_ms: 230, cost_per_min: 0.022, voices: ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Puck', 'Charon', 'Fenrir', 'Orus'] },
    { id: 'eleven-turbo-v2.5', label: 'Turbo v2.5', vendor: 'ElevenLabs', latency_ms: 210, cost_per_min: 0.032, voices: ['Voice from your ElevenLabs library'] },
    { id: 'aura-2', label: 'Aura-2', vendor: 'Deepgram', latency_ms: 165, cost_per_min: 0.015, voices: ['thalia', 'andromeda', 'helena', 'apollo', 'arcas'] },
    { id: 'gpt-4o-mini-tts', label: 'GPT-4o mini TTS', vendor: 'OpenAI', latency_ms: 220, cost_per_min: 0.015, voices: ['marin', 'cedar', 'alloy', 'coral', 'sage'] },
    { id: 'azure-neural', label: 'Neural voices', vendor: 'Microsoft Azure', latency_ms: 245, cost_per_min: 0.016, voices: ['en-IN-NeerjaNeural', 'en-IN-PrabhatNeural', 'hi-IN-SwaraNeural'] },
    { id: 'bulbul-v3', label: 'Bulbul v3', vendor: 'Sarvam', latency_ms: 240, cost_per_min: 0.008, voices: ['anushka (female)', 'manisha (female)', 'vidya (female)', 'arya (female)', 'abhilash (male)', 'karun (male)', 'hitesh (male)'] },
    { id: 'sonic-3.6', label: 'Sonic 3.6', vendor: 'Cartesia', latency_ms: 110, cost_per_min: 0.016, voices: ['Voice from your Cartesia library'] },
    { id: 'falcon-2', label: 'Falcon 2', vendor: 'Murf', latency_ms: 100, cost_per_min: 0.005, voices: ['Voice from your Murf library'] },
    { id: 'eleven-v4', label: 'Eleven v4', vendor: 'ElevenLabs', latency_ms: 240, cost_per_min: 0.038, voices: ['Voice from your ElevenLabs library'] },
    { id: 'eleven-v4-turbo', label: 'Eleven v4 Turbo', vendor: 'ElevenLabs', latency_ms: 145, cost_per_min: 0.026, voices: ['Voice from your ElevenLabs library'] },
    { id: 'eleven-v3-conversational', label: 'v3 Conversational', vendor: 'ElevenLabs', latency_ms: 225, cost_per_min: 0.034, voices: ['Voice from your ElevenLabs library'] },
    { id: 'gemini-3.8-flash-lite-tts', label: 'Gemini 3.8 Flash-Lite TTS', vendor: 'Google', latency_ms: 160, cost_per_min: 0.006, voices: ['Kore', 'Aoede', 'Leda'] },
  ],
};

// ── Workspace settings (Settings page) ───────────────────────────────────────
const orgSettings = {};
function settingsOf(org) {
  return (orgSettings[org] ||= {
    workspace: { timezone: 'Asia/Kolkata', language: 'en-IN', calling_hours: { from: '09:30', to: '19:00', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'] }, max_parallel_calls: 10 },
    telephony: { record_calls: true, dnd_check: true, no_reply_under_seconds: 5 },
    calling_defaults: { tries: 3, gap_minutes: 60, on: ['no_answer', 'busy', 'unreachable', 'network_error', 'call_dropped', 'no_reply', 'voicemail', 'caller_hung_up'] },
    data: { recordings_days: 90, transcripts_days: 365, results_days: 180, reference_days: 7, mask_numbers_for_users: false },
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────
const nowIso = () => new Date().toISOString();
const me = () => users.find((u) => u.email.toLowerCase() === signedInEmail.toLowerCase());
function memberships() {
  const u = me();
  // A platform admin can open any workspace; everyone else sees only their own org.
  if (!u) return ORGS.filter((o) => o.org_id === 'org_moglix');
  if (u.org_id === '*') return ORGS;
  return ORGS.filter((o) => o.org_id === u.org_id).map((o) => ({ ...o, role: u.role }));
}
const orgOf = (q) => q?.get?.('org_id') || memberships()[0]?.org_id || 'org_moglix';
const inOrg = (q) => (x) => (x.org_id || 'org_moglix') === orgOf(q) && (!x.campaign_id || seesCampaign(x.campaign_id));
const belongsToOrg = (x, org) => !x || (x.org_id || 'org_moglix') === org;
const agentByKey = (k) => agents.find((a) => a.key === k);
const campaignById = (id) => campaigns.find((c) => c.campaign_id === id);
const callById = (id) => calls.find((c) => c.call_id === id) || (liveCall?.call_id === id ? liveCall : null);
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
const HAS_CALL = new Set(['captured', 'disconnected_early', 'no_outputs', 'completed']);
const hasOutputs = (x) => x.outputs && Object.keys(x.outputs).length > 0;
const NOT_REACHED = new Set(['no_answer', 'busy', 'rejected', 'unreachable', 'retry_exhausted', 'retry_scheduled']);
const ATTEMPTED = new Set(['dialled', 'calling', 'in_progress', 'failed', 'blocked', 'invalid_number', ...HAS_CALL, ...NOT_REACHED]);
const OPEN = new Set(['pending', 'queued', 'dialled', 'calling', 'in_progress', 'retry_scheduled']);

function campaignStatus(c) {
  // Campaign-level failure (system or setup), never because individual calls failed.
  if (c.failed) return 'failed';
  if (!c.contacts.length) return 'ready';
  if (c.contacts.every((x) => x.status === 'input_validation_failed' || x.reason === 'data_validation_failed')) return 'failed';
  if (c.stopped && !c.contacts.some((x) => x.attempts || HAS_CALL.has(x.status))) return 'cancelled';
  if (c.contacts.some((x) => OPEN.has(x.status))) return c.paused ? 'paused' : 'running';
  if (c.contacts.some((x) => x.status === 'cancelled')) return 'partially_completed';
  return 'completed';
}
/** First dial to last dial end: how long the campaign took to place every call. */
function runTime(c) {
  const at = c.contacts.flatMap((x) => x.attempts_detail || []);
  if (!at.length) return { first_dial_at: null, last_call_end_at: null, run_seconds: null };
  const first = Math.min(...at.map((a) => Date.parse(a.started_at)));
  const last = Math.max(...at.map((a) => Date.parse(a.ended_at || a.started_at)));
  return { first_dial_at: new Date(first).toISOString(), last_call_end_at: new Date(last).toISOString(), run_seconds: Math.round((last - first) / 1000) };
}
function campaignSummary(c) {
  const a = agentByKey(c.agent);
  return {
    campaign_id: c.campaign_id, name: c.name, agent: c.agent, provider: c.provider, source: c.source, archived_at: c.archived_at || null,
    description: c.description, created_at: c.created_at, status: campaignStatus(c),
    rows_answered: planOf(a).mode === 'group' ? c.contacts.reduce((n, x) => n + rowStates(c, x).filter((r) => r.state === 'answered').length, 0) : null,
    contacts_count: c.contacts.length, file_rows: c.file_rows || c.contacts.reduce((n, x) => n + (x.items?.length || 1), 0),
    by_group: c.contacts.reduce((m, x) => { const k = OUTCOMES[contactOutcome(x)]?.group || 'failed'; m[k] = (m[k] || 0) + 1; return m; }, {}),
    ...runTime(c),
    responses_count: c.contacts.filter((x) => HAS_CALL.has(x.status)).length,
    dialled_count: c.contacts.filter((x) => ATTEMPTED.has(x.status)).length,
    counts: c.contacts.reduce((m, x) => { const k = x.status === 'captured' || x.status === 'disconnected_early' || x.status === 'completed' ? `completed:${x.call_result || (x.status === 'captured' ? 'conversation' : 'disconnected_early')}` : x.status; m[k] = (m[k] || 0) + 1; return m; }, {}),
    schema: { label: a?.label || c.agent },
    // Progress column on the live Campaigns list: "N reached of M calls · R rows".
    progress: (() => {
      const g = c.contacts.reduce((m, x) => { const k = OUTCOMES[contactOutcome(x)]?.group || 'failed'; m[k] = (m[k] || 0) + 1; return m; }, {});
      const fileRows = c.file_rows || c.contacts.reduce((n, x) => n + (x.items?.length || 1), 0);
      return { reached: g.reached || 0, not_reached: g.not_reached || 0, failed: g.failed || 0, in_progress: g.in_progress || 0, not_dialed: g.not_dialled || 0,
        total_calls: c.contacts.length - (g.not_dialled || 0), total_rows: fileRows };
    })(),
  };
}
function callRow(c) {
  return {
    call_id: c.call_id, started_at: c.started_at, contact_name: c.contact_name,
    contact_name_matched_by: c.campaign_id ? 'campaign' : '', phone: c.phone, agent: c.agent,
    duration_seconds: c.duration_seconds, status: c.status, num_turns: c.num_turns,
    campaign_name: c.campaign_name || '', summary: plainSummary(c), total_tokens: c.total_tokens, call_result: c.call_result || null,
  };
}
function filterCalls(q) {
  let list = [...calls, ...(liveCall ? [liveCall] : [])].filter(inOrg(q));
  if (q.get('hours')) { const t = Date.now() - Number(q.get('hours')) * 3600000; list = list.filter((c) => Date.parse(c.started_at) >= t); }
  if (q.get('campaign_id')) list = list.filter((c) => c.campaign_id === q.get('campaign_id'));
  if (q.get('agent')) list = list.filter((c) => c.agent === q.get('agent'));
  if (q.get('min_duration')) list = list.filter((c) => (c.duration_seconds || 0) >= Number(q.get('min_duration')));
  if (q.get('max_duration')) list = list.filter((c) => (c.duration_seconds || 0) <= Number(q.get('max_duration')));
  const term = (q.get('q') || '').trim().toLowerCase();
  if (term) list = list.filter((c) => [c.contact_name, c.phone, c.campaign_name, c.call_id, c.agent, c.summary].some((v) => String(v || '').toLowerCase().includes(term)));
  return list.sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
}
const outputsOf = (call) => {
  const t = [...(call?.events || [])].reverse().find((e) => e.kind === 'TOOL_CALL' && e.tool === 'submit_call_outputs');
  return t?.args || null;
};
const summarise = (outputs, turns, userTurns) => {
  if (outputs && Object.keys(outputs).length) return Object.entries(outputs).map(([k, v]) => `${k}: ${v}`).join(' · ');
  if (!userTurns) return `Agent spoke, caller never did (${turns} turn${turns === 1 ? '' : 's'})`;
  return `Ended without a reported outcome (${turns} turns)`;
};

// ── Rows: the unit of work. The call has a status; every uploaded row has a state. ──
const ROW_STATES = { rejected: 'Rejected', skipped: 'Skipped', waiting: 'Waiting', answered: 'Answered', partly: 'Partly answered', not_covered: 'Not covered', not_reached: 'Not reached' };
/** How a row is said out loud: the agent's own pattern, or its first two row columns. */
const sayRow = (a, values) => {
  const pattern = planOf(a).say_as;
  if (pattern) return pattern.replace(/\{(\w+)\}/g, (_, k) => values?.[k] ?? '').trim();
  return rowColumns(a).slice(0, 2).map((k) => values?.[k]).filter(Boolean).join(', ');
};
/**
 * One entry per uploaded row of a contact. A row is answered when its answers were saved, which happens during the call,
 * row by row; rows a call did not get to are not covered; rows of a contact nobody reached are not reached.
 */
function rowStates(c, x) {
  const a = agentByKey(c.agent); const o = contactOutcome(x); const g = OUTCOMES[o]?.group;
  const talked = (x.attempts_detail || []).some((t) => t.stream?.connected) || HAS_CALL.has(x.status);
  const open = () => (g === 'not_dialled' ? (o === 'bad_data' ? 'rejected' : 'skipped') : talked && g !== 'not_reached' ? 'not_covered' : g === 'in_progress' ? 'waiting' : 'not_reached');
  const base = (it) => ({ campaign_id: c.campaign_id, primary_id: x.primary_id, contact: x.name, phone: x.phone, row: it.row ?? x.row ?? 0, n: it.n ?? 1, of: x.items?.length || 1,
    say: it.values ? sayRow(a, it.values) : '', values: it.values || {}, call_label: (x.parts || 1) > 1 ? `call ${x.part} of ${x.parts}` : '', call_status: OUTCOMES[o]?.label || '', outcome: o, last: it.last || null,
    next_at: x.status === 'retry_scheduled' ? x.next_attempt_at || null : null });
  if (!x.items?.length) return [{ ...base({}), state: hasOutputs(x) ? 'answered' : open(), answer: hasOutputs(x) ? x.outputs : null, saved_second: null }];
  const dur = calls.find((k) => k.call_id === x.call_id)?.duration_seconds || 0;
  return rowsOf(a, x).map((it) => {
    const got = it.answer && !Object.values(it.answer).includes('not_covered') && Object.keys(it.answer).some((k) => k !== 'row' && it.answer[k] !== '' && it.answer[k] != null) ? it.answer : null;
    return { ...base(it), state: got ? 'answered' : open(), answer: got, saved_second: got && dur ? Math.round(dur * (0.2 + (0.7 * it.n) / (x.items.length + 0.5))) : null };
  });
}
/** Every uploaded row of a campaign in file order, with the rows that were skipped before any call. */
function campaignRows(c) {
  const a = agentByKey(c.agent);
  const skipped = (c.skipped_rows || []).map((s) => ({ campaign_id: c.campaign_id, primary_id: null, contact: s.contact || '', phone: '', row: s.row, n: 0, of: 0, say: sayRow(a, s.values), values: s.values,
    call_label: '', call_status: '', outcome: '', last: null, next_at: null, state: 'skipped', reason: s.reason, answer: null, saved_second: null }));
  return [...c.contacts.flatMap((x) => rowStates(c, x)), ...skipped].sort((p, q) => p.row - q.row).map((r) => ({ ...r, state_label: ROW_STATES[r.state] }));
}

/** One line in words for the call log: the agent's own note when it wrote one, otherwise what was saved or why nothing was. Never raw field names. */
function plainSummary(c) {
  const out = c.outputs || outputsOf(c);
  if (out && Object.keys(out).length) {
    const looksLikeJson = (s) => /^\s*[\[{]/.test(String(s || ''));
    const preferred = [out.call_summary, out.summary, out.agent_remarks, out.detailed_remarks, out.status_reason]
      .find((v) => typeof v === 'string' && v.trim() && !looksLikeJson(v));
    const note = preferred || Object.entries(out)
      .filter(([k, v]) => !/_json$|payload/i.test(k) && typeof v === 'string' && v.trim().length > 20 && !looksLikeJson(v))
      .map(([, v]) => v.trim())
      .sort((p, q) => q.length - p.length)[0];
    const n = Object.values(out).filter((v) => v !== '' && v != null && !(Array.isArray(v) && !v.length)).length;
    if (c.answers_source === 'transcript') return `Hung up before answering. ${n} answer${n === 1 ? '' : 's'} read from the transcript`;
    return note || `${n} answer${n === 1 ? '' : 's'} saved`;
  }
  const row = contactOfCall(c); const why = row && noAnswers(row);
  if (why && why.key !== 'in_progress') return why.label;
  return (c.events || []).some((e) => e.kind === 'USER_TURN') ? 'Hung up before answering' : 'Caller never spoke';
}
function contactOfCall(c) {
  const camp = c.campaign_id && campaignById(c.campaign_id);
  return camp?.contacts.find((x) => x.call_id === c.call_id || (x.attempts_detail || []).some((t) => t.call_id === c.call_id)) || null;
}
/**
 * A caller who talked and hung up before the agent saved anything: Echo reads the transcript once, by itself, and keeps
 * what it can. The call status does not change; the answers are marked as read from the transcript.
 */
function fillFromTranscripts() {
  for (const c of campaigns) for (const x of c.contacts) {
    if (hasOutputs(x) || contactOutcome(x) !== 'caller_hung_up') continue;
    const call = calls.find((k) => k.call_id === x.call_id); const said = (call?.events || []).filter((e) => e.kind === 'USER_TURN');
    const text = (agentByKey(c.agent)?.output_variables || []).find((v) => !v.fields && /remark|note|summary|comment/i.test(v.key));
    if (said.length < 2 || !text || [...String(x.primary_id)].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 2) continue;
    x.outputs = { [text.key]: `Caller said: "${said.slice(-1)[0].text}"` }; x.answers_source = 'transcript';
    call.outputs = x.outputs; call.answers_source = 'transcript';
  }
}

function metrics(days, org = 'org_moglix', agent = '') {
  const from = Date.now() - days * 86400000;
  const inWindow = campaigns.filter((c) => (c.org_id || 'org_moglix') === org && Date.parse(c.created_at) >= from && (!agent || c.agent === agent));
  const rows = inWindow.flatMap((c) => c.contacts.map((x) => ({ ...x, agent: c.agent })));
  const gatedRow = (r) => r.status === 'input_validation_failed' || r.reason === 'data_validation_failed' || r.reason === 'duplicate_row' || !agentByKey(r.agent)?.ozonetel_campaign;
  const gated = rows.filter(gatedRow).length;
  const dialled = rows.filter((r) => !gatedRow(r) && (r.attempts_detail?.length || ATTEMPTED.has(r.status)));
  const attempts = dialled.flatMap((r) => r.attempts_detail || []);
  const answeredAttempt = (a) => a.stream?.connected || a.mapped?.result === 'technical_drop';
  const reached = dialled.filter((r) => (r.attempts_detail || []).some(answeredAttempt) || HAS_CALL.has(r.status)).length;
  const completed = rows.filter((r) => r.status === 'completed' || r.status === 'captured' || r.status === 'disconnected_early');
  const conversation = completed.filter((r) => (r.call_result || (r.status === 'captured' ? 'conversation' : '')) === 'conversation');
  const achieved = conversation.filter(hasOutputs).length;
  const open = rows.filter((r) => OPEN.has(r.status)).length;
  const callbacks = rows.filter((r) => hasOutputs(r) && (r.outputs?.callback_time || r.outputs?.callback_date)).length;
  const talk = attempts.reduce((n, a) => n + (answeredAttempt(a) ? a.talk_seconds || 0 : 0), 0);
  const byStatus = rows.reduce((m, r) => { const k = r.status === 'captured' || r.status === 'disconnected_early' ? 'completed' : r.status; m[k] = (m[k] || 0) + 1; return m; }, {});
  const byResult = completed.reduce((m, r) => { const k = r.call_result || 'conversation'; m[k] = (m[k] || 0) + 1; return m; }, {});
  const cs = calls.filter((c) => (c.org_id || 'org_moglix') === org && Date.parse(c.started_at) >= from && (!agent || c.agent === agent));
  const sum = (f) => cs.reduce((n, c) => n + (Number(f(c)) || 0), 0);
  const rate = (a, b) => (b ? a / b : 0);
  return {
    funnel: {
      planned: rows.length, campaigns: inWindow.length, will_dial: rows.length - gated, gated,
      // Completed (Overview funnel): reached contacts whose call has finished.
      attempted: dialled.length, connected: reached, connected_rate: rate(reached, dialled.length),
      completed: dialled.filter((r) => ((r.attempts_detail || []).some(answeredAttempt) || HAS_CALL.has(r.status)) && !OPEN.has(r.status)).length,
      achieved, achieved_rate: rate(achieved, conversation.length),
      inconclusive: conversation.length - achieved, inconclusive_rate: rate(conversation.length - achieved, conversation.length),
      callbacks_open: callbacks, tech_failures: byResult.technical_drop || 0,
      attempts: attempts.length, answer_rate: rate(attempts.filter(answeredAttempt).length, attempts.length),
      attempts_per_call: dialled.length ? Math.round((attempts.length / dialled.length) * 10) / 10 : 0,
      reach_rate: rate(reached, dialled.length), conversation: conversation.length, conversation_rate: rate(conversation.length, dialled.length),
      outcome_rate: rate(achieved, conversation.length), open, talk_seconds: talk, by_status: byStatus, by_result: byResult,
      by_outcome: rows.reduce((m, r) => { const k = contactOutcome(r); m[k] = (m[k] || 0) + 1; return m; }, {}),
      by_group: rows.reduce((m, r) => { const k = OUTCOMES[contactOutcome(r)]?.group || 'failed'; m[k] = (m[k] || 0) + 1; return m; }, {}),
    },
    active_calls: (liveCall ? 1 : 0) + rows.filter((r) => r.status === 'in_progress').length,
    avg_duration_seconds: cs.length ? Math.round((sum((c) => c.duration_seconds) / cs.length) * 10) / 10 : 0,
    avg_turns_per_call: cs.length ? Math.round((sum((c) => c.num_turns) / cs.length) * 10) / 10 : 0,
    total_tokens: sum((c) => c.total_tokens), total_turns: sum((c) => c.num_turns), total_calls: cs.length,
    storage_connected: true,
  };
}

// ── Overview call log (live console, Oct 2026) ───────────────────────────────
// One row per dialled contact plus console calls. Statuses use the live 12 buckets.
const BUCKETS = ['completed', 'caller_hung_up', 'no_reply', 'voicemail', 'no_answer', 'busy', 'unreachable', 'wrong_number', 'blocked', 'rejected', 'call_dropped', 'network_error'];
const BUCKET_LABEL = { completed: 'Completed', caller_hung_up: 'Caller hung up', no_reply: 'No reply', voicemail: 'Voicemail', no_answer: 'Not picked', busy: 'Busy/Callback Requested',
  unreachable: 'Unreachable', wrong_number: 'Wrong number', blocked: 'Blocked', rejected: 'Rejected', call_dropped: 'Call dropped', network_error: 'Network error', unresolved: 'Not yet classified' };
// Status Reason wording as live shows it (busy, unreachable, blocked and rejected were not seen live on 30 Oct; worded to match).
const STATUS_REASON = { completed: 'The agent finished the conversation', caller_hung_up: 'The caller hung up before the agent finished',
  no_reply: 'The call was picked up but the caller never spoke', voicemail: 'Voicemail or a recorded message answered', no_answer: 'It rang but nobody answered',
  busy: 'The line was busy', unreachable: 'The number was switched off or out of reach', wrong_number: 'The number is invalid', blocked: 'The number is blocked',
  rejected: 'The caller rejected the call', call_dropped: 'The call connected but the agent audio never went out',
  network_error: 'An unrecognised provider response (flagged for review) (InterWorkingUnspecified)', unresolved: '' };
function logRows(org = 'org_moglix') {
  const out = [];
  for (const c of campaigns) {
    if ((c.org_id || 'org_moglix') !== org) continue;
    const a = agentByKey(c.agent);
    for (const x of c.contacts) {
      const o = contactOutcome(x); const g = OUTCOMES[o]?.group;
      if (g === 'not_dialled' || (o === 'waiting' && !x.attempts_detail?.length)) continue;
      const call = x.call_id ? callById(x.call_id) : null; const last = (x.attempts_detail || []).slice(-1)[0];
      const key = BUCKETS.includes(o) ? o : 'unresolved'; const out1 = x.outputs || {};
      out.push({ call_id: call?.call_id || `${c.campaign_id}:${x.primary_id}`, call_time: call?.started_at || last?.started_at || x.captured_at || x.dispatched_at || c.created_at,
        agent: a?.label || c.agent, campaign: c.name, uploaded_by: c.created_by || (c.source === 'clarix' ? 'clarix@example.com' : 'admin@example.com'),
        caller_name: x.name || '', phone: x.phone || '', email: x.email || '', summary: call ? plainSummary(call) : '',
        status: BUCKET_LABEL[key], status_key: key, status_reason: STATUS_REASON[key] || noAnswers(x)?.label || '',
        callback_at: out1.callback_date || out1.callback_time ? [out1.callback_date, out1.callback_time].filter(Boolean).join(' ') : null,
        duration_seconds: call?.duration_seconds ?? last?.talk_seconds ?? null, retries: Math.max(0, (x.attempts_detail?.length || x.attempts || 1) - 1),
        goal_reached: hasOutputs(x) ? 'Yes' : 'No', campaign_id: c.campaign_id, primary_id: x.primary_id });
    }
  }
  for (const k of calls) if ((k.org_id || 'org_moglix') === org && !k.campaign_id && seesCampaign('console')) {
    out.push({ call_id: k.call_id, call_time: k.started_at, agent: agentByKey(k.agent_key || k.agent)?.label || k.agent, campaign: 'Call console', uploaded_by: k.started_by || 'admin@example.com',
      caller_name: k.contact_name || '', phone: k.phone || k.called_number || '', email: '', summary: plainSummary(k), status: BUCKET_LABEL[k.num_turns ? 'completed' : 'no_reply'],
      status_key: k.num_turns ? 'completed' : 'no_reply', status_reason: STATUS_REASON[k.num_turns ? 'completed' : 'no_reply'], callback_at: null, duration_seconds: k.duration_seconds ?? null, retries: 0,
      goal_reached: k.outputs && Object.keys(k.outputs).length ? 'Yes' : 'No' });
  }
  return out.sort((a, b) => Date.parse(b.call_time) - Date.parse(a.call_time));
}
// ── Calling report (Calling-Report-Logic.md v1) ──────────────────────────────
// One row per uploaded contact plus console calls. Status, reason and goal are decided once, when the row reaches a
// final state, and kept on the row (x.report); only rows still being dialled are worked out again.
// Phones the workspace treats as internal tests, partitioned by org. Demo seed: the admin's one-row trial upload in Moglix.
const testNumbersByOrg = new Map([[
  'org_moglix',
  new Set((S.batches || []).filter((b) => b.uploadedBy === 'demo.admin@example.com' && b.rows.length === 1).slice(0, 1).map((b) => normalisePhone(b.rows[0].phone))),
]]);
const testNumbersOf = (org = 'org_moglix') => {
  const k = org || 'org_moglix';
  if (!testNumbersByOrg.has(k)) testNumbersByOrg.set(k, new Set());
  return testNumbersByOrg.get(k);
};
// Console and playground calls are always tests.
const IN_FLIGHT = new Set(['waiting', 'calling', 'on_call', 'will_retry']);
const DND_LINE = new Set(['unreachable', 'blocked', 'rejected', 'network_error']);
function contactCallResult(agent, outcome, outputs, inputs, seed) {
  if (outcome === 'wrong_number') return 'wrong_number';
  const o = outputs || {};
  if (o.callback_time || o.callback_date || o.call_result === 'callback_requested') return 'callback';
  if (Object.keys(o).length && agent?.goal_config?.call_goals?.some((g) => g.enabled !== false)) {
    const ev = evaluateCallGoals(agent.goal_config, o, inputs || {});
    if (ev.overall === 'positive') return 'accepted';
    if (ev.overall === 'negative') return 'negative';
    if (ev.overall === 'partial') return 'partial';
  }
  return resultFromAnswers(outputs, seed);
}
function contactFacts(c, x, call) {
  const o = contactOutcome(x); const last = (x.attempts_detail || []).slice(-1)[0];
  const talk = call?.duration_seconds ?? last?.talk_seconds ?? 0;
  const spoke = call ? call.events?.some((e) => e.kind === 'USER_TURN') ?? (call.num_turns > 0) : ['completed', 'caller_hung_up', 'wrong_number'].includes(o);
  const agent = agentByKey(c.agent);
  return {
    isTest: testNumbersOf(c.org_id || 'org_moglix').has(normalisePhone(x.phone)),
    badData: o === 'bad_data' ? x.validation_error || 'Failed the upload check' : o === 'repeated_number' ? 'Same phone number as an earlier row' : null,
    stopped: o === 'stopped' || o === 'expired', inProgress: IN_FLIGHT.has(o),
    // Open question Q1: a busy tone counts as not picked (No answer) until PM decides otherwise.
    line: o === 'no_answer' || o === 'busy' ? 'no_answer' : DND_LINE.has(o) ? 'dnd' : o === 'voicemail' ? 'voicemail' : 'picked',
    talkSeconds: talk, spoke, audioFailed: o === 'call_dropped',
    result: contactCallResult(agent, o, x.outputs, x.context, x.primary_id),
  };
}
function reportRow(c, x) {
  const call = x.call_id ? callById(x.call_id) : null; const last = (x.attempts_detail || []).slice(-1)[0];
  const agent = agentByKey(c.agent);
  const stg = settingsOf(c.org_id || 'org_moglix');
  const facts = contactFacts(c, x, call); const key = `${x.status}|${(x.attempts_detail || []).length}|${x.call_id || ''}|${facts.isTest}|${agent?.updated_at || ''}|${stg.telephony?.no_reply_under_seconds || ''}|${Object.keys(x.outputs || {}).length}`;
  if (!x.report || x.report.key !== key) { const d = decideStatus(facts); x.report = { key, ...d, decided_at: nowIso() }; }
  const batch = c.clarix_batch_id ? S.batches?.find((b) => b.id === c.clarix_batch_id) : null;
  const out = x.outputs || {}; const d = personOutcome(x.report, x.outcome_override);
  return { id: x.call_id || `${c.campaign_id}:${x.primary_id}`, call_id: x.call_id || null, campaign_id: c.campaign_id, primary_id: x.primary_id,
    call_date: call?.started_at || last?.started_at || null, uploaded_at: c.created_at, agent: agent?.label || c.agent, agent_key: c.agent,
    // The uploaded file's name and uploader, as Clarix knows them (plan D3, D5).
    campaign: c.file_name || batch?.file || c.name, uploaded_by: c.uploaded_by || batch?.uploadedBy || c.created_by || '',
    caller_name: x.name || '', phone: x.phone || '', email: x.email || '', summary: call ? plainSummary(call) : '',
    call_status: d.call_status, status_reason: d.status_reason, goal_reached: d.goal_reached, test_status: x.report.test_status, test_goal: x.report.test_goal,
    outcome_source: d.outcome_source, changed_by: d.changed_by, changed_at: d.changed_at, change_note: d.change_note, review_status_reason: d.review_status_reason,
    callback_at: out.callback_date || out.callback_time ? [out.callback_date, out.callback_time].filter(Boolean).join(' ') : null,
    duration_seconds: call?.duration_seconds ?? last?.talk_seconds ?? null, retries: Math.max(0, (x.attempts_detail || []).length - 1), units: numbersOf(x.context),
    // The row as uploaded, and what the agent saved: the campaign page shows both as columns.
    inputs: flatValues(x.context), answers: flatValues(out) };
}
function reportRows(org = 'org_moglix') {
  const out = [];
  for (const c of campaigns) if ((c.org_id || 'org_moglix') === org && seesCampaign(c.campaign_id) && userCanSeeCampaign(org, c)) for (const x of c.contacts) out.push(reportRow(c, x));
  for (const k of calls) if ((k.org_id || 'org_moglix') === org && !k.campaign_id && seesCampaign('console')) {
    const facts = { isTest: true, line: 'picked', talkSeconds: k.duration_seconds || 0, spoke: (k.num_turns || 0) > 0, result: contactCallResult(agentByKey(k.agent_key || k.agent), 'completed', k.outputs, k.context, k.call_id) };
    out.push({ id: k.call_id, call_id: k.call_id, campaign_id: 'console', call_date: k.started_at, uploaded_at: k.started_at, agent: agentByKey(k.agent_key || k.agent)?.label || k.agent, agent_key: k.agent_key || k.agent,
      campaign: 'Call console', uploaded_by: k.started_by || 'admin@example.com', caller_name: k.contact_name || '', phone: k.phone || k.called_number || '', email: '', summary: plainSummary(k),
      ...personOutcome(decideStatus(facts), k.outcome_override), callback_at: null, duration_seconds: k.duration_seconds ?? null, retries: 0 });
  }
  return out;
}
function reportScope(q) {
  const days = Number(q.get('days') || 0);
  return { from: q.get('from') || (days ? new Date(Date.now() - days * 86400000).toISOString() : null), to: q.get('to') || null,
    agents: (q.get('agents') || '').split(',').filter(Boolean), includeTests: q.get('include_tests') === '1', campaign: q.get('campaign') || '', unit: q.get('unit') || '' };
}
const echoAgentsMeta = (org = '') => [...new Map(agents.filter((a) => !org || belongsToOrg(a, org)).map((a) => [a.key, { key: a.key, label: a.label, numberFields: [...new Set(a.input_variables.filter((v) => v.type === 'number').map((v) => v.key))],
  columns: a.input_variables.filter((v) => v.type !== 'phone' && !/^contact_|email|name$/.test(v.key)).map((v) => ({ field: v.key, type: v.type })) }])).values()];

/** Period, status chips and column filters, exactly as the Overview sends them (since, status, filters). */
function scopedLog(q, skipCol) {
  const since = Date.parse(q.get('since') || '') || Date.now() - Number(q.get('days') || 30) * 86400000;
  const statuses = (q.get('status') || '').split(',').filter(Boolean);
  let filters = {}; try { filters = JSON.parse(q.get('filters') || '{}'); } catch { /* ignore bad filters */ }
  return logRows(orgOf(q)).filter((r) => Date.parse(r.call_time) >= since && (!statuses.length || statuses.includes(r.status_key))
    && Object.entries(filters).every(([col, f]) => {
      if (col === skipCol || !f) return true; const v = r[col];
      if (f.in) return f.in.includes(v == null ? '' : String(v));
      if (f.contains) return String(v ?? '').toLowerCase().includes(String(f.contains).toLowerCase());
      if (f.from || f.to) { const t = Date.parse(v); return !!t && (!f.from || t >= Date.parse(f.from)) && (!f.to || t <= Date.parse(f.to) + 86399999); }
      if (f.min != null || f.max != null) return v != null && (f.min == null || v >= f.min) && (f.max == null || v <= f.max);
      return true;
    }));
}
function callStatus(rows) {
  const m = { attempted: rows.length, unresolved: 0 }; for (const k of BUCKETS) m[k] = 0;
  for (const r of rows) m[r.status_key] = (m[r.status_key] || 0) + 1;
  return m;
}

function analyse(call) {
  const o = outputsOf(call) || {};
  const status = String(o.status || '');
  const callback = o.callback_time || o.callback_date;
  const accepted = /accept/i.test(status) || o.po_acceptance_intent === 'ACCEPTED' || o.aligned === true;
  const priority = o.escalate_to || /not received|issue|wrong/i.test(status) ? 'High' : callback ? 'Medium' : 'Low';
  const actions = [];
  if (callback) actions.push(`Call back at ${callback}`);
  if (/not received|copy/i.test(status)) actions.push('Resend the PO copy to the supplier by email');
  if (o.escalate_to) actions.push(`Escalate to ${o.escalate_to}`);
  if (!Object.keys(o).length) actions.push('Retry the call; no outcome was reported');
  return {
    priority, issue_resolved: Object.keys(o).length ? accepted : false,
    executive_summary: plainSummary(call),
    call_purpose: agentByKey(call.agent)?.description || `Outbound call by ${agentByKey(call.agent)?.label || call.agent}`,
    issue_category: status || 'No outcome', suggested_issue: accepted ? '' : status || 'Caller did not engage',
    action_items: actions, analyzed_at: nowIso(),
  };
}

// A few seconds of quiet tone so the audio player has something real to play.
function wav(seconds) {
  const rate = 8000, n = Math.round(rate * Math.min(Math.max(seconds || 6, 3), 600));
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate, on = Math.floor(t / 1.6) % 2 === 0 ? 1 : 0.15;
    buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * (on > 0.5 ? 220 : 180) * t) * 1800 * on * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t))), 44 + i * 2);
  }
  return buf;
}

// ── Agent sync to Clarix (target behaviour: every save pushes) ───────────────
function touch(a) {
  a.updated_at = nowIso();
  a.updated_by = signedInEmail;
  if (a.synced_platform) pushAgent(a);
}
async function pushAgent(a) {
  if (a.synced_platform && a.synced_platform !== 'clarix') {
    // Webhook: nothing to push for the agent itself; results are posted per row. Others are not connected in the mock.
    const t = syncTargets(a.org_id).find((x) => x.platform_key === a.synced_platform);
    return Object.assign(a, t?.connected ? { sync_status: 'synced', sync_last_error: null, synced_at: nowIso() } : { sync_status: 'failed', sync_last_error: `${t?.label || a.synced_platform} is not connected for this workspace` });
  }
  a.sync_status = 'pending';
  const body = {
    id: a.key, name: a.label, description: a.description || '', ozonetel_campaign: a.ozonetel_campaign || '', voice: a.voice || 'Aoede',
    provider: a.providers?.[0] || 'gemini', direction: 'outbound', version: Date.parse(a.updated_at),
    input_fields: a.input_variables.map((v) => ({ key: v.key, type: v.type, required: true, label: v.key, share_on_call: v.share_on_call !== false })),
    // Clarix keeps one row per sheet row, so answers for each row arrive as plain fields next to the call's own answers.
    output_fields: a.output_variables.flatMap((v) => v.type === 'list'
      ? (v.fields || []).filter((f) => f.key !== 'row').map((f) => ({ key: f.key, type: f.type, required: false, label: f.label || f.key, description: f.description, options: f.options }))
      : [{ key: v.key, type: v.type, required: !!v.required, label: v.label, description: v.description, options: v.options }]),
  };
  try {
    const r = await fetch(`${CLARIX_URL}/public/webhooks/exchange/agents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`Clarix answered ${r.status}`);
    Object.assign(a, { sync_status: 'synced', sync_last_error: null, synced_at: nowIso() });
  } catch (e) {
    // Clarix not running: keep the state honest instead of pretending.
    Object.assign(a, { sync_status: 'failed', sync_last_error: `Could not reach Clarix (${e.message})` });
  }
}

// ── Agent views ──────────────────────────────────────────────────────────────
function shortEngineLabel(kind, id) {
  const raw = ENGINES[kind]?.find((x) => x.id === id)?.label || id || '';
  return raw.replace(/\s*\([^)]*\)$/, '');
}
function agentModelTags(a) {
  const e = a?.engine || {};
  if (e.mode === 's2s' || (!e.stt && e.s2s)) return [shortEngineLabel('s2s', e.s2s) || 'Gemini 3.8 Live'];
  return [
    shortEngineLabel('stt', e.stt || 'saaras-v4'),
    shortEngineLabel('llm', e.llm || 'gpt-6-luna'),
    shortEngineLabel('tts', e.tts || 'bulbul-v3'),
  ].filter(Boolean);
}
function testerAgent(a) {
  return {
    key: a.key, label: a.label,
    voice: a.voice || '',
    engine: a.engine || null,
    providers: a.providers.map((p) => ({
      key: p, label: PROVIDERS.find((x) => x.key === p)?.label || p,
      default_voice: a.voice || VOICES[p]?.[0]?.[0] || '',
      voices: (VOICES[p] || []).map(([name, gender]) => ({ name, gender })),
    })),
    input_variables: a.input_variables, output_variables: a.output_variables,
    input_columns: a.input_variables.map((v) => v.key), ozonetel_campaign: a.ozonetel_campaign || '',
  };
}
function generated(a) {
  const plan = planOf(a);
  const grouped = plan.mode === 'group';
  const rowCols = grouped ? rowColumns(a) : [];
  const input = ['## Call details', '', ...a.input_variables.filter((v) => v.share_on_call !== false && !rowCols.includes(v.key)).map((v) => `- ${v.key}: {{${v.key}}}`),
    ...(grouped ? ['', '## Rows to cover on this call ({{row_count}})', '', 'Each row is numbered and has: ' + rowCols.join(', ') + '.', '{{rows}}', '',
      `Go through the rows in the order given. Cover at most ${plan.max_rows} rows. When you report, send one entry per row with its row number, including rows you could not cover.`] : [])].join('\n');
  const output = ['## Outcome reporting', '', 'Before you end the call, call submit_call_outputs once with these fields:', '',
    ...a.output_variables.flatMap((v) => v.type === 'list'
      ? [`- ${v.key} (list, one entry per item)${v.required ? ', required' : ''}: ${v.description || v.label || ''}. Each entry has:`,
         ...(v.fields || []).map((f) => `    - ${f.key} (${f.type}${f.options?.length ? `: one of ${f.options.join(' | ')}` : ''})`)]
      : [`- ${v.key} (${v.type}${v.options?.length ? `: one of ${v.options.join(' | ')}` : ''})${v.required ? ', required' : ''}: ${v.description || v.label || ''}`])].join('\n');
  return { input, output, derived: [] };
}
function promptFrom(a, sections) {
  const g = generated(a);
  return sections.filter((s) => s.enabled !== false)
    .map((s) => (s.kind === 'input' || s.kind === 'output') && !(s.body || '').trim() ? g[s.kind] : s.body || '')
    .join('\n\n');
}

// ── Rows and grouping (PRD-ECHO-19 section 4) ────────────────────────────────
const phoneKeyOf = (a) => a?.input_variables.find((v) => v.type === 'phone')?.key;
const COMPLETED_OMT_ITEM_STATUSES = new Set(['PICKUP_DONE', 'CANCELLED', 'CANCELED', 'CLOSED', 'DELIVERED', 'SHORT_CLOSED']);
function enrichPhoneForLookup(val) {
  const raw = String(val ?? '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  let tail = '';
  if (digits.length >= 5) tail = digits.slice(-5);
  else if (digits.length > 0) tail = digits.padStart(5, '0');
  else {
    let h = 0;
    for (const ch of raw) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    tail = String(h % 100000).padStart(5, '0');
  }
  return `98111${tail}`;
}
function skipReasonForRow(a, ctx) {
  const plan = planOf(a);
  if (plan.acceptance_only) {
    const itemStatus = String(ctx?.PO_Item_Status_Value || '').trim().toUpperCase();
    const portalStatus = String(ctx?.Supp_portal_status || '').trim().toLowerCase();
    if (COMPLETED_OMT_ITEM_STATUSES.has(itemStatus)) {
      return `Filtered out: completed/closed PO (${itemStatus})`;
    }
    const isAcceptance = portalStatus === 'no action' || portalStatus === 'pending' || portalStatus === '' || itemStatus === 'ACCEPTANCE_PENDING';
    if (!isAcceptance) {
      return `Filtered out: not an acceptance call (Supp_portal_status=${ctx?.Supp_portal_status || 'N/A'}, PO_Item_Status_Value=${ctx?.PO_Item_Status_Value || 'N/A'})`;
    }
  }
  for (const rule of plan.skip || []) {
    const op = String(rule?.op || rule?.operator || '').toLowerCase();
    if (!op || op === 'not_acceptance' || !rule?.column) continue;
    const raw = String(ctx?.[rule.column] ?? '').trim();
    const rawLow = raw.toLowerCase();
    if (op === 'is') {
      const val = String(rule.value ?? '').trim();
      const valLow = val.toLowerCase();
      if (rawLow === valLow || (valLow === '0' && raw !== '' && Number(raw) === 0)) {
        return rule.reason || `Filtered out: ${rule.column} is ${raw}`;
      }
    } else if (op === 'in') {
      const vals = (Array.isArray(rule.values) ? rule.values : String(rule.value ?? '').split(','))
        .map((x) => String(x).trim().toLowerCase())
        .filter((x) => x !== '');
      if (vals.includes(rawLow)) {
        return rule.reason || `Filtered out: ${rule.column} (${raw})`;
      }
    } else if (op === 'not_in') {
      const vals = (Array.isArray(rule.values) ? rule.values : String(rule.value ?? '').split(','))
        .map((x) => String(x).trim().toLowerCase());
      if (!vals.includes(rawLow)) {
        return rule.reason || `Filtered out: ${rule.column} (${raw})`;
      }
    }
  }
  return null;
}
function rowColumns(a) {
  const plan = planOf(a);
  if (plan.mode !== 'group') return [];
  if (plan.row_columns?.length) return plan.row_columns;
  return a.input_variables.map((v) => v.key).filter((k) => !plan.call_columns.includes(k) && k !== plan.group_by && k !== phoneKeyOf(a));
}
function answerFields(a) {
  const key = planOf(a).answers_key;
  const v = a?.output_variables.find((x) => x.key === key && x.type === 'list') || a?.output_variables.find((x) => x.type === 'list');
  return v ? (v.fields || []).map((f) => f.key) : [];
}
const answersKey = (a) => planOf(a).answers_key || a?.output_variables.find((x) => x.type === 'list')?.key || '';
/** Call level answers only (the per row list removed). */
function callOutputs(a, o) { const k = answersKey(a); return Object.fromEntries(Object.entries(o || {}).filter(([x, v]) => x !== k && !Array.isArray(v))); }
function fileRow(a, ctx, n) {
  const pk = phoneKeyOf(a);
  if (pk) {
    const phone = String(ctx[pk] || '').replace(/\D/g, '').slice(-10);
    const bad = phone.length !== 10 ? `${pk || 'phone'} "${ctx[pk] || ''}" is not a valid number` : null;
    return { row: n, ctx, phone, bad };
  }
  if (a?.data_enrichment?.enabled) {
    const lk = a.data_enrichment.lookup_key || 'supplier_id';
    const lv = String(ctx[lk] || '').trim();
    const phone = enrichPhoneForLookup(lv);
    const bad = phone.length !== 10 ? `${lk} is missing (required to enrich supplier phone)` : null;
    return { row: n, ctx, phone, bad, enriched_phone: !!phone };
  }
  return { row: n, ctx, phone: '', bad: 'phone is missing' };
}
const toSortable = (v) => { const s = String(v ?? '').trim(); const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s); if (d) return `${d[3]}-${d[2]}-${d[1]}`; return s !== '' && !isNaN(Number(s)) ? Number(s) : s; };
function groupRows(a, rows) {
  const plan = planOf(a);
  if (plan.mode !== 'group') return rows.map((r) => ({ key: r.ctx[a.primary_id_key] || `row-${r.row}`, rows: [r], part: 1, parts: 1, skipped: [] }));
  const by = plan.group_by || phoneKeyOf(a);
  const groups = new Map();
  for (const r of rows) { const k = String(r.ctx[by] ?? '').trim() || `row-${r.row}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const out = [];
  const cap = Math.max(1, Number(plan.max_rows) || 8);
  for (const [k, list] of groups) {
    if (plan.order_by) list.sort((p, q) => { const x = toSortable(p.ctx[plan.order_by]), y = toSortable(q.ctx[plan.order_by]); return (x < y ? -1 : x > y ? 1 : 0) * (plan.order_dir === 'desc' ? -1 : 1); });
    const chunks = plan.overflow === 'cap' ? [list.slice(0, cap)] : Array.from({ length: Math.ceil(list.length / cap) }, (_, i) => list.slice(i * cap, i * cap + cap));
    chunks.forEach((ch, i) => out.push({ key: chunks.length > 1 ? `${k} (${i + 1} of ${chunks.length})` : k, rows: ch, part: i + 1, parts: chunks.length, skipped: plan.overflow === 'cap' && i === 0 ? list.slice(cap) : [] }));
  }
  return out;
}
/** Second and later rows with the same phone (row by row agents): kept, not dialled, shown as Repeated number. */
function markRepeats(a, contacts) {
  if (planOf(a).mode === 'group') return contacts;
  const seen = new Set();
  for (const x of contacts) {
    if (x.status !== 'pending' || !x.phone) continue;
    if (seen.has(x.phone)) Object.assign(x, { status: 'input_validation_failed', reason: 'duplicate_row', validation_error: 'Same phone number as an earlier row' });
    else seen.add(x.phone);
  }
  return contacts;
}
function contactFrom(a, g) {
  const first = g.rows[0];
  const plan = planOf(a);
  const grouped = plan.mode === 'group';
  const rowCols = rowColumns(a);
  const ctx = grouped ? Object.fromEntries(Object.entries(first.ctx).filter(([k]) => !rowCols.includes(k))) : first.ctx;
  const items = grouped ? g.rows.map((r, i) => ({ n: i + 1, row: r.row, ref: r.ref || null, values: Object.fromEntries(rowCols.map((k) => [k, r.ctx[k] ?? ''])) })) : null;
  if (grouped) Object.assign(ctx, { row_count: String(items.length), rows: items.map((it) => `${it.n}. ${rowCols.map((k) => `${k}: ${it.values[k]}`).join(' · ')}`).join('\n') });
  const name = first.name || ctx.contact_name || ctx.supplier_name || ctx.name || `Row ${first.row}`;
  return { primary_id: grouped ? g.key : first.ref || g.key, name, phone: first.phone, context: ctx, row: first.row, items, part: g.part, parts: g.parts,
    not_covered_rows: g.skipped.map((r) => r.row), status: first.bad ? 'input_validation_failed' : 'pending', validation_error: first.bad, outputs: {} };
}
/** Each row of a grouped call with the answer the agent gave for it (matched by row number). */
function rowsOf(a, x) {
  const list = Array.isArray(x.outputs?.[answersKey(a)]) ? x.outputs[answersKey(a)] : [];
  return (x.items || []).map((it) => ({ ...it, answer: list.find((e) => Number(e.row) === it.n) || null }));
}
const STATIC_GROUP_SAMPLE_KEYS = new Set([
  'PO_Item_Status_Value', 'Supp_portal_status', 'Supplier_PO_YM', 'PO_Type_Value',
  'is_cpt_flag', 'uom', 'omt_status', 'omt_bucket', 'EMS_item_Status_Value', 'SPO_Credit_Type',
]);
function templateRows(a) {
  const keys = a.input_variables.map((v) => v.key);
  const sample = a.input_variables.map((v) => v.sample ?? '');
  if (planOf(a).mode !== 'group') return [keys, sample];
  const rowCols = rowColumns(a);
  return [keys, ...[1, 2, 3].map((n) => a.input_variables.map((v) => {
    const val = v.sample ?? '';
    if (!rowCols.includes(v.key) || n === 1 || val === '') return val;
    if (v.key === 'spo_id' && /^\d+$/.test(val)) return String(Number(val) + n - 1);
    if (v.key === 'spo_item_id') {
      const m = /^(\d+)(-\d+)$/.exec(val);
      if (m) return `${Number(m[1]) + n - 1}${m[2]}`;
    }
    if (v.type === 'date' || v.type === 'number' || STATIC_GROUP_SAMPLE_KEYS.has(v.key)) return val;
    return `${val} (${n})`;
  }))];
}
/** Mock answers for a grouped call: one entry per row, the last rows left uncovered when the call ran long. */
function fakeGroupAnswers(a, x, seed) {
  const key = answersKey(a);
  const v = a.output_variables.find((o) => o.key === key);
  let h = 0; for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const pick = (arr) => arr[(h = (h * 1103515245 + 12345) >>> 0) % arr.length];
  const covered = Math.max(1, x.items.length - (x.items.length > 3 ? 1 : 0));
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  if (a?.key === 'saaniya3_0_post_po_acceptance') {
    const entries = x.items.map((it) => {
      const spo = String(it.values.spo_id || '');
      const itemId = String(it.values.spo_item_id || '');
      if (it.n > covered) {
        return {
          row: it.n, spo_id: spo, spo_item_id: itemId,
          outcome_status: 'Needs Time / Callback', follow_up_required: 'Yes',
          accepted: 'No', rejected: 'No', reject_reason: 'Not covered before call end',
          accept_schedule: '', summary: `PO ${spo} not covered before call ended; follow-up scheduled.`,
        };
      }
      const outcome = pick(['Accepted', 'Accepted', 'Accepted - Delayed', 'Rejected', 'Already Accepted', 'Blocker / On Hold']);
      const accepted = outcome === 'Accepted' || outcome === 'Accepted - Delayed' || outcome === 'Already Accepted' ? 'Yes' : 'No';
      const rejected = outcome === 'Rejected' ? 'Yes' : 'No';
      const followUp = outcome === 'Accepted' || outcome === 'Already Accepted' ? 'No' : 'Yes';
      const sched = accepted === 'Yes' ? (outcome === 'Accepted - Delayed' ? day(8) : (it.values.target_pickup_date || day(5))) : '';
      const reason = outcome === 'Accepted - Delayed'
        ? 'Raw material transit lead time +4 days'
        : outcome === 'Rejected'
          ? 'Commercial rate / MOQ mismatch'
          : outcome === 'Blocker / On Hold'
            ? (it.values.QC_Hold_Remark || it.values.clarification_to_SRE || 'Pending SRE / drawing clarification')
            : '';
      return {
        row: it.n, spo_id: spo, spo_item_id: itemId,
        outcome_status: outcome, follow_up_required: followUp,
        accepted, rejected, reject_reason: reason, accept_schedule: sched,
        summary: `PO ${spo} (${it.values.MSN_Description || 'item'}): ${outcome}${sched ? ` for ${sched}` : ''}${reason ? ` — ${reason}` : ''}.`,
      };
    });
    const anyAcc = entries.some((e) => e.accepted === 'Yes');
    const allAcc = entries.every((e) => e.accepted === 'Yes');
    const anyRej = entries.some((e) => e.rejected === 'Yes');
    const allRej = entries.every((e) => e.rejected === 'Yes');
    const anyFu = entries.some((e) => e.follow_up_required === 'Yes');
    const firstSched = entries.find((e) => e.accept_schedule)?.accept_schedule || '';
    const reasons = [...new Set(entries.map((e) => e.reject_reason).filter(Boolean))];
    return {
      summary: `${x.name || 'Supplier'} discussed ${covered} of ${entries.length} pending PO row(s): ${entries.map((e) => `${e.spo_id} (${e.outcome_status})`).join('; ')}.`,
      call_status: 'Connected / Live Conversation',
      status_reason: '',
      outcome_status: entries[0]?.outcome_status || 'Accepted',
      follow_up_required: anyFu ? 'Yes' : 'No',
      accepted: allAcc ? 'Yes' : anyAcc ? 'Partial' : 'No',
      rejected: allRej ? 'Yes' : anyRej ? 'Partial' : 'No',
      reject_reason: reasons.join('; '),
      accept_schedule: firstSched,
      [key]: entries,
    };
  }
  const entries = x.items.map((it) => {
    if (it.n > covered) return { row: it.n, ...Object.fromEntries((v.fields || []).filter((f) => f.type === 'enum' && f.options?.includes('not_covered')).map((f) => [f.key, 'not_covered'])) };
    const e = { row: it.n };
    for (const f of v.fields || []) {
      if (f.key === 'row') continue;
      if (f.type === 'enum') e[f.key] = pick((f.options || []).filter((o) => o !== 'not_covered').slice(0, 4)) || '';
      else if (f.type === 'date') e[f.key] = pick([day(3), day(5), day(9), '']);
      else if (f.type === 'number') e[f.key] = pick([0, Number(it.values.pending_qty || it.values.quantity || 0) || '', '']);
      else e[f.key] = '';
    }
    return e;
  });
  const callOut = Object.fromEntries(a.output_variables.filter((o) => o.type !== 'list' && o.required).map((o) => [o.key, o.type === 'enum' ? (o.options || [])[0] : o.type === 'number' ? covered : '']));
  return { ...callOut, [key]: entries };
}

// ── Dialling simulation ──────────────────────────────────────────────────────
// Mirrors live: about half the rows connect; the rest stay "dialled" because the
// no-answer / busy result never comes back.
function settleRow(camp, row, status, extra = {}) {
  Object.assign(row, { status, call_result: null, next_attempt_at: null, ...extra });
  notifyClarix(camp, row);
}
// What happens on one dial in target mode, weighted like real supplier lists.
function rollKind(roll) {
  if (roll < 0.10) return ['ring_out', null];
  if (roll < 0.15) return ['no_response', null];
  if (roll < 0.18) return ['normal_unspecified', null];
  if (roll < 0.26) return ['busy', null];
  if (roll < 0.30) return ['subscriber_absent', null];
  if (roll < 0.31) return ['no_route', null];
  if (roll < 0.33) return ['congestion', null];
  if (roll < 0.34) return ['invalid_number', null];
  if (roll < 0.36) return ['answered', 'technical_drop'];
  if (roll < 0.38) return ['answered', 'voicemail'];
  if (roll < 0.50) return ['answered', 'no_response'];
  if (roll < 0.62) return ['answered', 'disconnected_early'];
  return ['answered', 'conversation'];
}
let RETRY_DEMO_MS = 20000; // PRD default is 60 minutes; 20 s so a demo sees it move
// Test hook (mock only): exact Ozonetel results queued per phone number, and short timers, so end to end
// checks (mock/e2e-status.mjs) are repeatable. Each entry is [kind, result] as in ozonetel.mjs simulate().
const DIAL_SCRIPT = new Map();
let WAIT_SCALE = 1;
function placeCampaignCall(camp, row) {
  if (row.status === 'cancelled' || camp.stopped || camp.paused) return;
  const roll = Math.random();
  if (MODE === 'live') { if (roll < 0.45) return; return connectCall(camp, row, roll > 0.7 ? 'conversation' : 'no_response', null); }
  const [kind, result] = DIAL_SCRIPT.get(row.phone)?.shift() || rollKind(roll);
  Object.assign(row, { status: 'calling', reason: null, call_result: null, next_attempt_at: null }); notifyClarix(camp, row);
  const n = (row.attempts_detail ||= []).length + 1;
  const sim = simulate({ kind, result, seed: `${camp.campaign_id}:${row.primary_id}:live${n}:${roll}`, startedAt: nowIso(), did: OZN_CAMPAIGNS[0].did });
  const att = record(n, sim);
  row.attempts_detail.push(att);
  row.attempts = n;
  if (kind === 'answered' && att.stream) {
    row.status = 'in_progress'; notifyClarix(camp, row);
    // The callback and the stream end arrive after the talk time; shortened for the demo.
    return setTimeout(() => { connectCall(camp, row, result, att); finishAttempt(camp, row, att); }, Math.min(att.talk_seconds, 12) * 1000 * WAIT_SCALE);
  }
  setTimeout(() => finishAttempt(camp, row, att), Math.min(att.ring_seconds, 8) * 1000 * WAIT_SCALE);
}
function finishAttempt(camp, row, att) {
  if (row.status === 'cancelled') return;
  const m = att.mapped;
  const cfg = agentByKey(camp.agent)?.retry || DEFAULT_RETRY;
  const answerRule = cfg.answer_field && (cfg.answer_values || []).map(String).includes(String(row.outputs?.[cfg.answer_field] ?? ''));
  // PRD-ECHO-11 section 10: never tried again for these reasons, whatever the outcome word says.
  const neverRetry = RETRY.never_reasons.includes(m.reason);
  if (!camp.stopped && !neverRetry && (retryAgain(att.outcome, att.attempt, cfg) || (answerRule && att.attempt < (cfg.tries || 1)))) {
    const next = new Date(Date.now() + RETRY_DEMO_MS).toISOString();
    settleRow(camp, row, 'retry_scheduled', { reason: m.reason || m.result, call_result: m.result || null, next_attempt_at: next });
    return setTimeout(() => placeCampaignCall(camp, row), RETRY_DEMO_MS);
  }
  // PRD-ECHO-11 section 10: every allowed try used and the line never settled it -> Retry Exhausted,
  // keeping what the last try was ("Retry exhausted: no answer 3 times"). Answered calls keep Completed.
  if (!neverRetry && m.status !== 'completed' && retryAgain(att.outcome, 0, cfg) && att.attempt >= (cfg.tries || 1)) {
    return settleRow(camp, row, 'retry_exhausted', { reason: m.reason || null, last_attempt_status: m.status, last_attempt_reason: m.reason || null, call_result: null });
  }
  settleRow(camp, row, m.status, { call_result: m.result || null, reason: m.reason || null, outputs: row.outputs || {}, call_id: row.call_id, recording_call_id: row.recording_call_id, captured_at: row.captured_at });
}
function connectCall(camp, row, result, att) {
  const donor = scriptFor(camp.agent);
  const started = new Date(Date.now() - (att ? att.talk_seconds * 1000 : 0));
  const id = `40715900${randomInt(10000000, 99999999)}`;
  const captured = result === 'conversation' && donor;
  const opening = { kind: 'AGENT_TURN', text: `Namaste, main ${agentByKey(camp.agent)?.label?.split(' ')[0] || 'Echo'} bol rahi hoon. Kya aap mujhe sun pa rahe hain?`, ts: new Date(started.getTime() + 2000).toISOString() };
  const events = captured
    ? donor.events.filter((e) => e.kind !== 'CALL_CONTEXT').map((e, i) => ({ ...e, ts: new Date(started.getTime() + (i + 1) * 4000).toISOString() }))
    : result === 'disconnected_early' ? [opening, { kind: 'USER_TURN', text: 'Haan... abhi baat nahi kar sakta.', ts: new Date(started.getTime() + 6000).toISOString() }]
    : result === 'voicemail' ? [opening, { kind: 'USER_TURN', text: 'The number you have dialled is not available. Please leave a message after the tone.', ts: new Date(started.getTime() + 5000).toISOString() }]
    : result === 'technical_drop' ? [] : [opening];
  let outputs = captured ? outputsOf({ events }) : null;
  const ag = agentByKey(camp.agent);
  if (captured && planOf(ag).mode === 'group' && row.items?.length) outputs = fakeGroupAnswers(ag, row, `${camp.campaign_id}:${row.primary_id}`);
  if (att?.stream) { att.stream.agent_finished = !!outputs; reOutcome(att); }
  const turns = events.filter((e) => e.kind.endsWith('_TURN')).length;
  const dur = att ? att.talk_seconds : captured ? turns * 4 + 3 : 8 + randomInt(10);
  const call = {
    call_id: id, org_id: camp.org_id || 'org_moglix', called_number: OZN_CAMPAIGNS[0].did, agent: camp.agent, agent_key: `ozonetel/${camp.agent}/${camp.provider}`,
    campaign_id: camp.campaign_id, contact_name: row.name, phone: row.phone, duration_seconds: dur,
    started_at: started.toISOString(), ended_at: new Date(started.getTime() + dur * 1000).toISOString(),
    mode: 'telephony', num_turns: turns, provider: camp.provider, source: 'campaign', status: 'completed',
    summary: result === 'voicemail' ? 'Voicemail answered; no message left' : summarise(outputs, turns, events.some((e) => e.kind === 'USER_TURN')),
    telephony_provider: 'ozonetel', tools_called: captured ? ['submit_call_outputs'] : [], total_tokens: turns * 13000,
    turn_shape: captured ? 'au' : 'a', variant: 'full', recording_source: 'ozonetel', recording_url: '',
    disconnect_reason: att?.provider?.HangupBy || (captured ? 'agent_end_call' : 'caller_hangup'), campaign_name: camp.name,
    context: { ...row.context, contact_name: row.name, contact_phone: row.phone },
    events: [{ kind: 'CALL_CONTEXT', ts: started.toISOString(), context: row.context }, ...events], outputs, call_result: result,
  };
  if (att) att.call_id = id;
  calls.push(call);
  Object.assign(row, { call_id: id, recording_call_id: id, captured_at: captured ? call.ended_at : null, outputs: outputs || {} });
  if (MODE === 'live') { Object.assign(row, { status: captured ? 'captured' : 'disconnected_early', call_result: captured ? 'conversation' : 'no_response' }); notifyClarix(camp, row, call); }
}
function scriptFor(agentKey) {
  const donor = calls.filter((c) => c.agent === agentKey && outputsOf(c));
  return donor.length ? donor[randomInt(donor.length)] : calls.find((c) => outputsOf(c));
}
// live: only connected calls, two fields. target: every change, with the PRD-ECHO-11 fields.
function notifyClarix(camp, row, call = null) {
  if (camp.source !== 'clarix') return;
  const ag = agentByKey(camp.agent);
  // Grouped call: one update per sheet row, each with the call's outcome and its own answers.
  if (row.items?.length && MODE === 'target') {
    for (const it of rowsOf(ag, row)) notifyOne(camp, row, call, { referenceId: it.ref || `${row.primary_id}:${it.n}`, outputs: { ...callOutputs(ag, row.outputs), ...(it.answer || {}) } });
    return;
  }
  notifyOne(camp, row, call, {});
}
function notifyOne(camp, row, call, over) {
  const connected = row.status === 'captured' || row.status === 'disconnected_early' || row.status === 'completed';
  if (MODE === 'live' && !connected) return;
  const body = MODE === 'live' ? { referenceId: row.primary_id, status: 'COMPLETED' } : {
    referenceId: row.primary_id, version: Date.now(), campaign_status: campaignStatus(camp).toUpperCase(),
    call_status: (connected ? 'completed' : row.status).toUpperCase(), call_result: row.call_result ? row.call_result.toUpperCase() : null,
    call_reason: row.reason ? row.reason.toUpperCase() : null, attempt_number: row.attempts || 1, max_attempts: 3,
    next_attempt_at: row.next_attempt_at || null, outputs: row.outputs || {}, talk_seconds: call ? Math.round(call.duration_seconds) : null,
    call_id: row.call_id || null, updated_at: nowIso(),
    outcome: contactOutcome(row), outcome_group: OUTCOMES[contactOutcome(row)]?.group || null,
    ...(() => { const t = rowTiming(row.attempts_detail || []); const last = (row.attempts_detail || []).slice(-1)[0]; return { attempt_number: t.attempts || 1, talk_seconds: t.talk_seconds, ring_seconds: t.ring_seconds, hangup_by: t.hangup_by, last_attempt_at: t.last_attempt_at, anomalies: last?.mapped?.anomalies || [], provider: last ? { Status: last.provider.Status, DialStatus: last.provider.DialStatus, CustomerStatus: last.provider.CustomerStatus, HangupBy: last.provider.HangupBy, monitorUCID: last.provider.monitorUCID } : null }; })(),
    last_attempt_status: row.last_attempt_status || null, last_attempt_reason: row.last_attempt_reason || null,
    attempt_log: (row.attempts_detail || []).map((a) => ({ attempt: a.attempt, startedAt: a.started_at, ringSeconds: a.ring_seconds, talkSeconds: a.stream?.connected ? a.talk_seconds : 0,
      callStatus: a.mapped.status.toUpperCase(), callResult: a.mapped.result ? a.mapped.result.toUpperCase() : null, callReason: a.mapped.reason ? a.mapped.reason.toUpperCase() : null,
      outcome: a.outcome, anomalies: a.mapped.anomalies, provider: { Status: a.provider.Status, DialStatus: a.provider.DialStatus, CustomerStatus: a.provider.CustomerStatus, HangupBy: a.provider.HangupBy } })),
    ...over,
  };
  fetch(`${CLARIX_URL}/__mock/exchange-webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}
function dialCampaign(camp) {
  const a = agentByKey(camp.agent);
  const flow = OZN_CAMPAIGNS.find((f) => f.name === a?.ozonetel_campaign);
  const providerOff = flow && integrationsOf(camp.org_id || flow.org_id)?.[flow.provider || 'ozonetel']?.status !== 'connected';
  if (camp.contacts.length && (!flow || !flow.enabled || providerOff)) {
    camp.failed = !flow ? 'calling_flow_missing' : !flow.enabled ? 'calling_flow_turned_off' : 'telephony_provider_disconnected';
    camp.contacts.filter((r) => r.status === 'pending').forEach((r) => settleRow(camp, r, 'cancelled', { reason: 'not_dialled_campaign_failed' }));
    return 0;
  }
  const rows = camp.contacts.filter((r) => r.status === 'pending' || r.status === 'dialled');
  rows.forEach((row, i) => {
    row.status = MODE === 'target' ? 'queued' : 'dialled';
    row.dispatched_at = nowIso();
    setTimeout(() => placeCampaignCall(camp, row), (6000 + i * 2500) * WAIT_SCALE);
  });
  return rows.length;
}

function schemaOutputsFor(a, context = {}, base = {}) {
  const out = { ...(base || {}) };
  const contact = context.contact_name || context.contact_person || context.supplier_name || 'Vendor Representative';
  const supplier = context.supplier_name || 'Supplier';
  const po = context.po_number || context.po_numbers_csv || context.po_numbers || context.spo_id || '45000101';
  const poFirst = String(po).split(',')[0].trim();
  const poItem = context.spo_item_id || `${poFirst}-01`;
  const item = context.item || context.item_details || context.item_summary || context.MSN_Description || 'Order items';
  const nextWeek = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  for (const v of a?.output_variables || []) {
    if (out[v.key] !== undefined && out[v.key] !== '') continue;
    if (v.key === 'call_result') out[v.key] = 'completed';
    else if (v.key === 'call_status') out[v.key] = 'Connected / Live Conversation';
    else if (v.key === 'contact_reached') out[v.key] = contact;
    else if (v.key === 'outcome_status') out[v.key] = 'Accepted';
    else if (v.key === 'follow_up_required') out[v.key] = 'No';
    else if (v.key === 'accepted') out[v.key] = 'Yes';
    else if (v.key === 'rejected') out[v.key] = 'No';
    else if (v.key === 'reject_reason' || v.key === 'status_reason' || v.key === 'callback_date') out[v.key] = '';
    else if (v.key === 'accept_schedule') out[v.key] = context.target_pickup_date || nextWeek;
    else if (v.key === 'summary' || v.key === 'call_summary' || v.key === 'agent_remarks' || v.key === 'detailed_remarks') {
      out[v.key] = `${contact} (${supplier}) confirmed PO ${po} (${item}) for dispatch on ${context.target_pickup_date || nextWeek}.`;
    } else if (v.key === 'po_outcomes_json') {
      out[v.key] = JSON.stringify([{
        spo_id: poFirst,
        po_status: 'Accepted',
        confirmed_schedule: nextWeek,
        reason_or_blocker: '',
        followup_needed: 'No',
        followup_date: '',
        line_summary: `Confirmed PO ${po} for ${nextWeek}.`,
      }]);
    } else if (v.key === 'line_outcomes_json') {
      out[v.key] = JSON.stringify([{
        orig_row_idx: 1,
        po_number: poFirst,
        dispatch_status: 'scheduled',
        committed_schedule_out: `${nextWeek}:100`,
        agent_remarks: `Confirmed PO ${po} for ${nextWeek}.`,
      }]);
    } else if (v.type === 'list') {
      out[v.key] = [{
        ...(v.fields?.some((f) => f.key === 'outcome_status') ? {
          row: 1,
          spo_id: poFirst,
          spo_item_id: poItem,
          outcome_status: 'Accepted',
          follow_up_required: 'No',
          accepted: 'Yes',
          rejected: 'No',
          reject_reason: '',
          accept_schedule: context.target_pickup_date || nextWeek,
          summary: `Confirmed PO ${poFirst} (${item}) for dispatch on ${context.target_pickup_date || nextWeek}.`,
        } : {}),
        ...(v.fields?.some((f) => f.key === 'po_status') ? { spo_id: poFirst, po_status: 'Accepted', confirmed_schedule: nextWeek } : {}),
        ...(v.fields?.some((f) => f.key === 'row' && !v.fields?.some((x) => x.key === 'outcome_status')) ? { row: 1, po_number: poFirst, dispatch_status: 'scheduled', committed_schedule_out: `${nextWeek}:100` } : {}),
      }];
    } else if (v.type === 'enum' && Array.isArray(v.options) && v.options.length) {
      out[v.key] = v.options[0];
    } else if (v.type === 'boolean') {
      out[v.key] = true;
    } else if (v.type === 'number') {
      out[v.key] = 1;
    } else if (v.type === 'date') {
      out[v.key] = nextWeek;
    } else if (v.required) {
      out[v.key] = `Confirmed (${nextWeek})`;
    }
  }
  return out;
}

// Console phone call: a scripted conversation revealed a turn at a time on /api/live.
function startConsoleCall(body, org = 'org_moglix') {
  const a = agentByKey(body.agent);
  const rawDonor = scriptFor(body.agent);
  const donor = rawDonor?.agent === body.agent ? rawDonor : null;
  const context = { ...(body.context || {}) };
  const agentFirst = a?.label?.split(' ')[0] || 'Echo';
  const who = context.contact_name || context.contact_person || context.supplier_name || 'sir';
  const orgLabel = context.plant_names || context.plant_name || context.Plant_Name || context.plant || 'Moglix procurement team';
  const poLabel = context.po_numbers_csv || context.po_number || context.po_numbers || context.spo_id || 'your open PO';
  const itemLabel = context.item || context.item_details || context.item_summary || context.MSN_Description || 'the scheduled items';

  let script;
  if (donor?.events?.some((e) => e.kind?.endsWith('_TURN'))) {
    // Substitute donor placeholders with the exact values entered in Call Console.
    const dPo = donor.context?.po_numbers || donor.context?.po_number || '';
    const dItem = donor.context?.item_details || donor.context?.item || '';
    const swaps = [
      [donor.contact_name?.split(' ')[0], (context.contact_name || context.contact_person)?.split(' ')[0]],
      [donor.context?.supplier_name, context.supplier_name],
      [donor.context?.plant_name, context.plant_name || context.plant_names || context.plant],
      [dPo, context.po_numbers_csv || context.po_number || context.po_numbers],
      [dItem, context.item_details || context.item || context.item_summary],
    ].filter(([from, to]) => from && to && from !== to);
    const swap = (t) => swaps.reduce((s, [from, to]) => s.split(String(from)).join(String(to)), t || '');
    script = donor.events.filter((e) => e.kind !== 'CALL_CONTEXT').map((e) => {
      if (e.text) return { ...e, text: swap(e.text) };
      if (e.kind === 'TOOL_CALL' && e.tool === 'submit_call_outputs') {
        return { ...e, args: schemaOutputsFor(a, context, e.args || {}) };
      }
      return e;
    });
  } else {
    const outArgs = schemaOutputsFor(a, context);
    script = [
      { kind: 'AGENT_TURN', text: `Namaste ${who} ji, main ${agentFirst} bol rahi hoon ${orgLabel} se. Kya do minute baat ho sakti hai?` },
      { kind: 'USER_TURN', text: 'Haan ji boliye, kaunse PO ke baare mein baat karni hai?' },
      { kind: 'AGENT_TURN', text: `Aapke pending PO ${poLabel} (${itemLabel}) ke schedule confirmation ke liye call kiya hai — kya yeh time par dispatch ho jayega?` },
      { kind: 'USER_TURN', text: 'Haan, yeh material agle hafte dispatch ke liye ready ho jayega.' },
      { kind: 'TOOL_CALL', tool: 'submit_call_outputs', args: outArgs },
      { kind: 'AGENT_TURN', text: `Dhanyavaad ${who} ji, maine confirmation note kar liya hai. Have a good day!` },
    ];
  }

  const started = new Date(Date.now() + 2000);
  const id = `40715900${randomInt(10000000, 99999999)}`;
  const phone = String(body.to || '').replace(/^\+91/, '');
  liveCall = {
    call_id: id, org_id: a?.org_id || org, started_at: started.toISOString(), agent: body.agent, agent_key: `ozonetel/${body.agent}/${body.provider}`,
    contact_name: context.contact_name || context.contact_person || context.supplier_name || '', phone, provider: body.provider, mode: 'telephony', source: 'console',
    status: 'in_progress', num_turns: 0, duration_seconds: 0, campaign_id: '', campaign_name: '', summary: '',
    total_tokens: 0, context, events: [{ kind: 'CALL_CONTEXT', ts: started.toISOString(), context }],
  };
  const live = liveCall;
  script.forEach((e, i) => setTimeout(() => {
    if (liveCall !== live) return;
    live.events.push({ ...e, ts: nowIso() });
    live.num_turns = live.events.filter((x) => x.kind.endsWith('_TURN')).length;
    live.duration_seconds = Math.max(1, Math.round((Date.now() - started.getTime()) / 1000));
  }, 1500 + (i + 1) * 1800));
  setTimeout(() => {
    if (liveCall !== live) return;
    const outputs = outputsOf(live) || schemaOutputsFor(a, context);
    Object.assign(live, {
      status: 'completed', ended_at: nowIso(), duration_seconds: Math.max(4, Math.round((Date.now() - started.getTime()) / 1000)),
      summary: summarise(outputs, live.num_turns, live.events.some((x) => x.kind === 'USER_TURN')),
      outputs, tools_called: outputs ? ['submit_call_outputs'] : [], total_tokens: live.num_turns * 13000,
      telephony_provider: 'ozonetel', recording_source: 'ozonetel', recording_url: '', disconnect_reason: 'agent_end_call',
      contact_name: live.contact_name || a?.label || '',
    });
    calls.push(live);
    credits.spend(live.org_id || 'org_moglix', 'test_call', `Console test call (${live.agent})`, Math.max(6, Math.ceil((live.duration_seconds || 30) / 60) * 6), live.call_id);
    liveCall = null;
  }, 1500 + (script.length + 1) * 1800 + 800);
  return id;
}

// ── Upload parsing ───────────────────────────────────────────────────────────
function multipart(req, buf) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(req.headers['content-type'] || '');
  if (!m) return {};
  const boundary = Buffer.from(`--${m[1] || m[2]}`);
  const out = {};
  let start = buf.indexOf(boundary);
  while (start !== -1) {
    const next = buf.indexOf(boundary, start + boundary.length);
    if (next === -1) break;
    const part = buf.slice(start + boundary.length + 2, next - 2);
    const sep = part.indexOf('\r\n\r\n');
    const head = part.slice(0, sep).toString('utf8');
    const name = /name="([^"]+)"/.exec(head)?.[1];
    const filename = /filename="([^"]*)"/.exec(head)?.[1];
    const content = part.slice(sep + 4);
    if (name) out[name] = filename !== undefined ? { filename, content } : content.toString('utf8');
    start = next;
  }
  return out;
}
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Words that mean the same column in the sheets people actually send.
const SYN = [['phone', 'mobile', 'contact', 'number', 'cell', 'tel', 'whatsapp', 'no'], ['name', 'person', 'supplier', 'vendor', 'customer', 'party', 'contact'], ['order', 'po', 'purchase'],
  ['qty', 'quantity', 'units', 'pcs', 'pending', 'open'], ['date', 'due', 'promised', 'delivery', 'eta', 'by'], ['code', 'id', 'no', 'number'], ['amount', 'value', 'outstanding', 'balance', 'rs', 'inr'], ['invoice', 'bill', 'inv'], ['item', 'material', 'product', 'description', 'sku']];
function closeness(key, header) {
  const a = String(key).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), b = String(header || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  let s = 0;
  for (const x of a) { let best = 0; for (const y of b) best = Math.max(best, x === y ? 2 : SYN.some((g) => g.includes(x) && g.includes(y)) ? 1 : x.length > 3 && y.length > 3 && x.slice(0, 4) === y.slice(0, 4) ? 1 : 0); s += best; }
  return s / Math.max(a.length, 1);
}
function proposeMapping(agent, headers) {
  const exact = new Set(agent.input_variables.map((v) => headers.findIndex((h) => norm(h) === norm(v.key))).filter((i) => i >= 0));
  const used = new Set(exact);
  return agent.input_variables.map((v, i) => {
    let index = headers.findIndex((h) => norm(h) === norm(v.key));
    let matched_by = index >= 0 ? 'name' : '';
    if (index < 0) {
      // Different words for the same column: pick the closest unused header.
      const best = headers.map((h, j) => ({ j, c: used.has(j) ? 0 : closeness(v.key, h) })).sort((x, y) => y.c - x.c)[0];
      if (best && best.c >= 1) { index = best.j; matched_by = 'ai'; used.add(index); }
    }
    if (index < 0 && i < headers.length && !headers[i]) { index = i; matched_by = 'position'; }
    return {
      column: v.key, index: index >= 0 ? index : null, header: index >= 0 ? headers[index] : null, matched_by: matched_by || null,
      required: v.type === 'phone' || v.key === agent.primary_id_key || (agent.data_enrichment?.enabled && v.key === agent.data_enrichment?.lookup_key && !phoneKeyOf(agent)),
      optional: !!(v.optional || v.allow_empty),
      role: v.type === 'phone' ? 'dial' : (agent.data_enrichment?.enabled && v.key === agent.data_enrichment?.lookup_key && !phoneKeyOf(agent)) ? 'enrich_phone' : v.key === agent.primary_id_key ? 'primary_id' : null,
    };
  });
}

// ── HTTP ─────────────────────────────────────────────────────────────────────
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-preview-as' };
// Preview as (Team and access): lists drop other teams' campaigns and Viewers get masked numbers.
const json = (res, status, body) => { res.writeHead(status, { ...CORS, 'Content-Type': 'application/json' }); res.end(JSON.stringify(previewShape(body))); };
const file = (res, buf, type, name, inline = false) => {
  res.writeHead(200, { ...CORS, 'Content-Type': type, 'Content-Length': buf.length, 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"` });
  res.end(buf);
};
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const fail = (res, status, error) => json(res, status, { error });

const routes = [];
const on = (method, pattern, fn, opts = {}) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), fn, ...opts });

on('POST', '/api/auth/login', ({ res, body }) => {
  const isSso = body?.sso === 'microsoft' || body?.sso === 'google';
  if (!body?.email || (!isSso && !body?.password)) return fail(res, 401, 'Wrong email or password');
  signedInEmail = String(body.email).trim().toLowerCase();
  const u = me();
  json(res, 200, {
    access_token: `local:${encodeURIComponent(signedInEmail)}:${randomUUID()}`,
    user_id: u?.user_id || 'u_admin',
  });
}, { open: true });
on('GET', '/api/me', ({ res, q }) => {
  const u = me();
  const org = orgOf(q);
  const meta = userMetaFor(org, u);
  const resolved = resolvedRolePerms(org, meta.role_preset);
  json(res, 200, {
    user_id: u?.user_id || 'u_admin',
    email: signedInEmail,
    display_name: meta.display_name,
    platform_admin: u ? u.platform_admin : true,
    agent_admin: u ? u.agent_admin : true,
    role_preset: meta.role_preset,
    view_pii: meta.view_pii,
    scope: meta.scope,
    permissions: resolved.permissions,
    memberships: memberships(),
  });
});

// Team & Granular RBAC
function countOrgAdmins(org) {
  return users.filter((x) => (x.org_id === org || x.org_id === '*') && x.role === 'org_admin').length;
}
on('GET', '/api/orgs/:org/users', ({ res, p }) => json(res, 200, orgUsersEnriched(p.org)));
on('POST', '/api/orgs/:org/users', ({ res, body, p }) => {
  const email = String(body.email || '').trim().toLowerCase();
  if (!email) return fail(res, 400, 'Give a valid email');
  if (users.some((u) => u.email.toLowerCase() === email)) return fail(res, 409, 'That email is already a member');
  const presetId = body.role_preset || (body.role === 'org_admin' ? 'ops_admin' : body.role === 'campaign_manager' ? 'campaign_manager' : 'viewer');
  const preset = resolvedRolePerms(p.org, presetId);
  const u = { user_id: `u_${randomUUID().slice(0, 8)}`, email, role: body.role || preset.legacy_role || 'user', agent_admin: !!preset.agent_admin, platform_admin: false, org_id: p.org, role_preset: presetId, display_name: body.display_name || undefined };
  users.push(u);
  const meta = userMetaFor(p.org, u);
  if (body.scope) meta.scope = body.scope;
  if (body.view_pii !== undefined) meta.view_pii = !!body.view_pii;
  recordRbacAudit(p.org, signedInEmail, `Added ${email} as ${preset.label}`, email);
  json(res, 201, { ...u, ...meta });
});
on('POST', '/api/orgs/:org/users/invite', ({ res, body, p }) => {
  const email = String(body.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) return fail(res, 400, 'Enter a valid work email address');
  if (users.some((u) => u.email.toLowerCase() === email)) return fail(res, 409, 'That email is already a member');
  const presetId = String(body.role_preset || 'campaign_manager');
  const preset = resolvedRolePerms(p.org, presetId);
  const uid = `u_${randomUUID().slice(0, 8)}`;
  const inviteToken = randomUUID().slice(0, 10);
  const u = {
    user_id: uid, email, role: preset.legacy_role || 'user', agent_admin: !!preset.agent_admin,
    platform_admin: false, org_id: p.org, role_preset: presetId,
    display_name: String(body.display_name || '').trim() || undefined,
    view_pii: body.view_pii !== undefined ? !!body.view_pii : !!preset.default_pii,
    status: 'invited', invited_at: nowIso(), invite_link: `https://theruka7.github.io/echo_prototype/login?invite=${inviteToken}&email=${encodeURIComponent(email)}`,
  };
  users.push(u);
  const meta = userMetaFor(p.org, u);
  meta.scope = body.scope || { type: 'all', group_ids: [], agent_keys: [] };
  if (Array.isArray(meta.scope.group_ids)) {
    for (const gid of meta.scope.group_ids) {
      const grp = groups.find((g) => g.group_id === gid && g.org_id === p.org);
      if (grp && !grp.member_ids.includes(uid)) grp.member_ids.push(uid);
    }
  }
  recordRbacAudit(p.org, signedInEmail, `Invited ${email} (${preset.label})`, email);
  json(res, 201, { user: { ...u, ...meta }, invite_link: u.invite_link });
});
on('POST', '/api/orgs/:org/users/:user/resend', ({ res, p }) => {
  const u = users.find((x) => x.user_id === p.user && x.org_id === p.org);
  if (!u) return fail(res, 404, 'User not found');
  const meta = userMetaFor(p.org, u);
  meta.invited_at = nowIso();
  meta.invite_link ||= `https://theruka7.github.io/echo_prototype/login?invite=${randomUUID().slice(0, 10)}&email=${encodeURIComponent(u.email)}`;
  recordRbacAudit(p.org, signedInEmail, `Resent invite to ${u.email}`, u.email);
  json(res, 200, { ...u, ...meta });
});
on('PATCH', '/api/orgs/:org/users/:user/role', ({ res, p, body }) => {
  const u = users.find((x) => x.user_id === p.user && x.org_id === p.org);
  if (!u) return fail(res, 404, 'User not found in this workspace');
  if (me()?.user_id === u.user_id) return fail(res, 400, 'You cannot change your own role');
  if (u.role === 'org_admin' && body.role !== 'org_admin' && countOrgAdmins(p.org) <= 1) {
    return fail(res, 400, 'Every workspace must keep at least one administrator');
  }
  u.role = body.role;
  const meta = userMetaFor(p.org, u);
  meta.role_preset = body.role === 'org_admin' ? 'ops_admin' : body.role === 'campaign_manager' ? 'campaign_manager' : 'viewer';
  recordRbacAudit(p.org, signedInEmail, `Changed role for ${u.email} to ${body.role}`, u.email);
  json(res, 200, { ...u, ...meta });
});
on('PATCH', '/api/orgs/:org/users/:user/access', ({ res, p, body }) => {
  const u = users.find((x) => x.user_id === p.user && x.org_id === p.org);
  if (!u) return fail(res, 404, 'User not found in this workspace');
  const meta = userMetaFor(p.org, u);
  if (body.role_preset) {
    const preset = resolvedRolePerms(p.org, body.role_preset);
    if (me()?.user_id === u.user_id && preset.legacy_role !== 'org_admin') {
      return fail(res, 400, 'You cannot demote yourself');
    }
    if (u.role === 'org_admin' && preset.legacy_role !== 'org_admin' && countOrgAdmins(p.org) <= 1) {
      return fail(res, 400, 'Workspace must keep at least one Org Owner or Operations Admin');
    }
    meta.role_preset = preset.id;
    u.role = preset.legacy_role || 'user';
    u.agent_admin = !!preset.agent_admin;
  }
  if (body.scope && typeof body.scope === 'object') meta.scope = body.scope;
  if ('view_pii' in body) meta.view_pii = !!body.view_pii;
  if (body.display_name !== undefined) meta.display_name = String(body.display_name || '').trim() || meta.display_name;
  recordRbacAudit(p.org, signedInEmail, `Updated access for ${u.email} (${meta.role_preset}, ${meta.scope?.type || 'all'})`, u.email);
  json(res, 200, { ...u, ...meta });
});
on('DELETE', '/api/orgs/:org/users/:user', ({ res, p }) => {
  const i = users.findIndex((x) => x.user_id === p.user && x.org_id === p.org); if (i < 0) return fail(res, 404, 'User not found');
  const target = users[i];
  if (me()?.user_id === target.user_id) return fail(res, 400, 'You cannot remove yourself from the workspace');
  if (target.role === 'org_admin' && countOrgAdmins(p.org) <= 1) return fail(res, 400, 'Workspace must keep at least one administrator');
  users.splice(i, 1); groups.forEach((g) => { g.member_ids = g.member_ids.filter((m) => m !== p.user); });
  recordRbacAudit(p.org, signedInEmail, `Removed ${target.email} from workspace`, target.email);
  json(res, 200, {});
});
on('GET', '/api/orgs/:org/rbac', ({ res, p }) => {
  const s = rbacStore(p.org);
  const orgAgents = agents.filter((a) => belongsToOrg(a, p.org) && !a.archived_at).map((a) => ({ key: a.key, label: a.label }));
  json(res, 200, {
    presets: RBAC_PRESETS,
    custom_roles: s.custom_roles,
    users: orgUsersEnriched(p.org),
    groups: groups.filter((g) => g.org_id === p.org),
    agents: orgAgents,
    audit_log: s.audit.slice(0, 60),
  });
});
on('POST', '/api/orgs/:org/rbac/roles', ({ res, p, body }) => {
  const label = String(body?.label || '').trim();
  if (!label) return fail(res, 400, 'Give the custom role a name');
  const s = rbacStore(p.org);
  const id = `role_${randomUUID().slice(0, 6)}`;
  const roleObj = {
    id,
    label,
    custom: true,
    legacy_role: body.legacy_role || 'campaign_manager',
    agent_admin: !!(body.permissions?.agents?.includes('edit_script') || body.permissions?.agents?.includes('edit_integrations')),
    summary: String(body.summary || 'Custom permission set configured by workspace admin').trim(),
    default_pii: !!body.default_pii,
    permissions: body.permissions || {},
  };
  s.custom_roles.push(roleObj);
  recordRbacAudit(p.org, signedInEmail, `Created custom role "${label}"`, label);
  json(res, 201, roleObj);
});
on('PUT', '/api/orgs/:org/rbac/roles/:id', ({ res, p, body }) => {
  const s = rbacStore(p.org);
  const r = s.custom_roles.find((x) => x.id === p.id);
  if (!r) return fail(res, 404, 'Custom role not found');
  if (body.label) r.label = String(body.label).trim();
  if (body.summary !== undefined) r.summary = String(body.summary).trim();
  if (body.permissions) r.permissions = body.permissions;
  if ('default_pii' in body) r.default_pii = !!body.default_pii;
  if (body.legacy_role) r.legacy_role = body.legacy_role;
  r.agent_admin = !!(r.permissions?.agents?.includes('edit_script') || r.permissions?.agents?.includes('edit_integrations'));
  recordRbacAudit(p.org, signedInEmail, `Updated custom role "${r.label}"`, r.label);
  json(res, 200, r);
});
on('DELETE', '/api/orgs/:org/rbac/roles/:id', ({ res, p }) => {
  const s = rbacStore(p.org);
  const idx = s.custom_roles.findIndex((x) => x.id === p.id);
  if (idx < 0) return fail(res, 404, 'Custom role not found');
  const [rem] = s.custom_roles.splice(idx, 1);
  recordRbacAudit(p.org, signedInEmail, `Deleted custom role "${rem.label}"`, rem.label);
  json(res, 200, {});
});
on('PATCH', '/api/admin/users/:user/agent-admin', ({ res, p, body }) => {
  if (!me()?.platform_admin) return fail(res, 403, 'Platform admin required');
  const u = users.find((x) => x.user_id === p.user); if (!u) return fail(res, 404, 'User not found');
  u.agent_admin = !!body.agent_admin; json(res, 200, u);
});
on('GET', '/api/orgs/:org/groups', ({ res, p }) => json(res, 200, groups.filter((g) => g.org_id === p.org)));
on('POST', '/api/orgs/:org/groups', ({ res, body, p }) => {
  const g = { group_id: `g_${randomUUID().slice(0, 8)}`, org_id: p.org, name: body.name, created_by: me()?.user_id || 'u_admin', member_ids: [] };
  groups.push(g); json(res, 201, g);
});
on('PATCH', '/api/orgs/:org/groups/:g', ({ res, p, body }) => {
  const g = groups.find((x) => x.group_id === p.g && x.org_id === p.org); if (!g) return fail(res, 404, 'Group not found');
  if (body.name !== undefined) g.name = body.name;
  if (body.description !== undefined) g.description = String(body.description || '');
  if (Array.isArray(body.agent_keys)) g.agent_keys = body.agent_keys;
  recordRbacAudit(p.org, signedInEmail, `Updated team group "${g.name}"`, g.name);
  json(res, 200, g);
});
on('DELETE', '/api/orgs/:org/groups/:g', ({ res, p }) => { const i = groups.findIndex((x) => x.group_id === p.g && x.org_id === p.org); if (i < 0) return fail(res, 404, 'Group not found'); groups.splice(i, 1); json(res, 200, {}); });
on('POST', '/api/orgs/:org/groups/:g/members', ({ res, p, body }) => { const g = groups.find((x) => x.group_id === p.g && x.org_id === p.org); if (!g) return fail(res, 404, 'Group not found'); if (!g.member_ids.includes(body.userId)) g.member_ids.push(body.userId); json(res, 200, g); });
on('DELETE', '/api/orgs/:org/groups/:g/members/:user', ({ res, p }) => { const g = groups.find((x) => x.group_id === p.g && x.org_id === p.org); if (!g) return fail(res, 404, 'Group not found'); g.member_ids = g.member_ids.filter((m) => m !== p.user); json(res, 200, g); });
// ── Integrations: telephony providers and result destinations (Settings) ────
// One setup flow for every integration: fill in its fields, Echo runs checks
// against the real service, and only a fully passing check can be saved.
// Saved integrations can be turned off (kept) or removed (needs confirming).
const integrationsByOrg = {};
function integrationsOf(org) {
  return (integrationsByOrg[org] ||= {
    ozonetel: { status: 'connected', config: { account: 'echo_ops', api_key: '••••••••3f2a' }, checked_at: nowIso(), connected_at: '2026-08-12T05:30:00Z' },
    clarix: { status: 'connected', config: { workspace: 'Main' }, checked_at: nowIso(), connected_at: '2026-08-20T05:30:00Z' },
    webhook: { status: 'connected', config: { url: 'https://your-system.example.com/echo-results', secret: '' }, checked_at: nowIso(), connected_at: '2026-09-02T05:30:00Z' },
    kaleyra_whatsapp: { status: 'connected', config: { sid: 'HXIN1748290184IN', api_key: '••••••••9c4e', sender: '+91 80 4718 2290' }, checked_at: nowIso(), connected_at: '2026-09-05T05:30:00Z' },
  });
}
const integrationView = (org) => INTEGRATION_CATALOG.map((c) => ({ ...c, status: 'not_set', ...(integrationsOf(org)[c.key] || {}) }));
const syncTargets = (org) => integrationView(org || 'org_moglix').filter((i) => i.kind === 'destination')
  .map((i) => ({ platform_key: i.key, label: i.label, connected: i.status === 'connected', needs_url: !!i.needs_url, url: i.config?.url || '' }));
const checkTokens = new Map();
const mask = (v) => (v ? `••••••••${String(v).slice(-4)}` : '');

on('GET', '/api/orgs/:org/integrations', ({ res, p }) => json(res, 200, integrationView(p.org)));
// Runs the integration's checks one by one; the first failure stops the rest.
on('POST', '/api/orgs/:org/integrations/:key/check', ({ res, p, body }) => {
  const cat = INTEGRATION_CATALOG.find((c) => c.key === p.key); if (!cat) return fail(res, 404, 'Unknown integration');
  const saved = integrationsOf(p.org)[p.key]?.config || {};
  const cfg = { ...saved, ...Object.fromEntries(Object.entries(body.config || {}).filter(([, v]) => v !== '' && !String(v).startsWith('••'))) };
  const missing = cat.fields.find((f) => !f.optional && !String(cfg[f.key] || '').trim());
  const bad = Object.values(cfg).some((v) => /fail|wrong/i.test(String(v)));
  const httpsBad = cat.fields.some((f) => f.type === 'url' && cfg[f.key] && !/^https:\/\//.test(cfg[f.key]));
  let stop = false;
  const flows = OZN_CAMPAIGNS.filter((f) => f.org_id === p.org && f.provider === p.key).length || 0;
  const checks = cat.checks.map((label, i) => {
    if (stop) return { label, ok: null, detail: 'Not run' };
    let ok = true; let detail = 'Passed';
    if (i === 0 && missing) { ok = false; detail = missing.type === 'oauth' ? 'Sign in first' : `${missing.label} is empty`; }
    else if (i === 0 && httpsBad) { ok = false; detail = 'Use an https:// address'; }
    else if (i === 1 && bad) { ok = false; detail = 'The service refused these details (401). Check them in the provider console.'; }
    else if (/Models listed/.test(label)) detail = `${(ENGINES.s2s.length + ENGINES.stt.length + ENGINES.llm.length + ENGINES.tts.length)} models available`;
    else if (/flows|numbers/.test(label)) detail = `${flows || 'Some'} found`;
    else if (/callbacks/.test(label)) detail = 'Test callback received in 0.4 s';
    else if (/2xx/.test(label)) detail = 'Answered 200 in 180 ms';
    if (!ok) stop = true;
    return { label, ok, detail };
  });
  const ok = checks.every((c) => c.ok);
  const token = ok ? `chk_${Math.random().toString(36).slice(2, 10)}` : null;
  if (token) checkTokens.set(token, { org: p.org, key: p.key, cfg });
  json(res, 200, { ok, checks, token, checked_at: nowIso() });
});
// Saving needs the token from a passing check made with these same details.
on('PUT', '/api/orgs/:org/integrations/:key', ({ res, p, body }) => {
  const t = checkTokens.get(body.token);
  if (!t || t.org !== p.org || t.key !== p.key) return fail(res, 409, 'Run the checks and pass them before saving');
  checkTokens.delete(body.token);
  const cat = INTEGRATION_CATALOG.find((c) => c.key === p.key);
  const config = Object.fromEntries(cat.fields.map((f) => [f.key, f.type === 'secret' ? mask(t.cfg[f.key]) : t.cfg[f.key] || '']));
  const cur = integrationsOf(p.org)[p.key];
  integrationsOf(p.org)[p.key] = { status: 'connected', config, checked_at: nowIso(), connected_at: cur?.connected_at || nowIso() };
  if (cat.kind === 'telephony' && !OZN_CAMPAIGNS.some((f) => f.org_id === p.org && f.provider === p.key)) fetchFlows(p.org, p.key);
  json(res, 200, integrationView(p.org).find((i) => i.key === p.key));
});
// Turn on or off without losing the setup.
on('PATCH', '/api/orgs/:org/integrations/:key', ({ res, p, body }) => {
  const cur = integrationsOf(p.org)[p.key]; if (!cur) return fail(res, 404, 'Not set up');
  cur.status = body.enabled ? 'connected' : 'disabled';
  json(res, 200, integrationView(p.org).find((i) => i.key === p.key));
});
on('DELETE', '/api/orgs/:org/integrations/:key', ({ res, p }) => {
  const cat = INTEGRATION_CATALOG.find((c) => c.key === p.key);
  delete integrationsOf(p.org)[p.key];
  let cleared = 0;
  for (const a of agents.filter((x) => (x.org_id || 'org_moglix') === p.org)) {
    if (cat?.kind === 'destination' && a.synced_platform === p.key) { a.synced_platform = null; a.sync_status = null; cleared++; }
    if (cat?.kind === 'telephony' && OZN_CAMPAIGNS.some((f) => f.provider === p.key && f.name === a.ozonetel_campaign)) { a.ozonetel_campaign = ''; cleared++; }
  }
  if (cat?.kind === 'telephony') for (let i = OZN_CAMPAIGNS.length - 1; i >= 0; i--) if (OZN_CAMPAIGNS[i].org_id === p.org && OZN_CAMPAIGNS[i].provider === p.key) OZN_CAMPAIGNS.splice(i, 1);
  json(res, 200, { removed: p.key, agents_cleared: cleared });
});
// Old agent dropdown feed: destinations that are set up and turned on.
on('GET', '/api/orgs/:org/sync-platforms', ({ res, p }) => json(res, 200, syncTargets(p.org)));

// ── Calling flows: fetched from each telephony provider, picked per workspace ──
// A provider account can hold hundreds of flows; only the ones turned on here
// show in an agent's "Calls go out on" list.
const FLOW_WORDS = ['sales', 'support', 'collections', 'renewals', 'feedback', 'onboarding', 'reminder', 'survey', 'dispatch', 'kyc', 'billing', 'service', 'leads', 'winback', 'escalation', 'delivery', 'payments', 'verification'];
const FLOW_TAILS = ['north', 'south', 'east', 'west', 'hindi', 'english', 'inbound', 'outbound', 'night', 'weekend', 'v2', 'test'];
const flowFetchedAt = {};
function fetchFlows(org, provider) {
  const have = new Set(OZN_CAMPAIGNS.filter((f) => f.org_id === org).map((f) => f.name));
  const n = provider === 'ozonetel' ? 164 : 38;
  let added = 0;
  for (let i = 0; i < n; i++) {
    const name = `${provider === 'ozonetel' ? '' : provider + '_'}${FLOW_WORDS[i % FLOW_WORDS.length]}_${FLOW_TAILS[(i * 7) % FLOW_TAILS.length]}_${String(i + 1).padStart(3, '0')}`;
    if (have.has(name)) continue;
    OZN_CAMPAIGNS.push({ name, type: ['IVR', 'Progressive', 'Preview', 'Predictive'][i % 4], did: `0800000${String(3000 + i).padStart(4, '0')}`, org_id: org, provider, enabled: false, direction: i % 5 === 3 ? 'inbound' : 'outbound' });
    added++;
  }
  flowFetchedAt[`${org}:${provider}`] = nowIso();
  return added;
}
for (const f of OZN_CAMPAIGNS) Object.assign(f, { provider: f.provider || 'ozonetel', enabled: f.enabled ?? true, direction: f.direction || 'outbound' });
for (const org of ['org_moglix', 'org_pi']) fetchFlows(org, 'ozonetel');

const flowRow = (f) => ({ ...f, used_by: agents.filter((a) => (a.org_id || 'org_moglix') === (f.org_id || 'org_moglix') && a.ozonetel_campaign === f.name).map((a) => a.label) });
on('GET', '/api/orgs/:org/telephony/flows', ({ res, p }) => {
  const list = OZN_CAMPAIGNS.filter((f) => f.org_id === p.org).map(flowRow);
  json(res, 200, { flows: list, fetched_at: Object.fromEntries(Object.entries(flowFetchedAt).filter(([k]) => k.startsWith(p.org + ':')).map(([k, v]) => [k.split(':')[1], v])) });
});
on('POST', '/api/orgs/:org/telephony/:provider/fetch', ({ res, p }) => {
  if (integrationsOf(p.org)[p.provider]?.status !== 'connected') return fail(res, 409, 'Turn the provider on first');
  const added = fetchFlows(p.org, p.provider);
  json(res, 200, { added, total: OZN_CAMPAIGNS.filter((f) => f.org_id === p.org && f.provider === p.provider).length, fetched_at: flowFetchedAt[`${p.org}:${p.provider}`] });
});
on('PUT', '/api/orgs/:org/telephony/flows/:name', ({ res, p, body }) => {
  const f = OZN_CAMPAIGNS.find((x) => x.org_id === p.org && x.name === p.name); if (!f) return fail(res, 404, 'Flow not found');
  const used = agents.filter((a) => (a.org_id || 'org_moglix') === (f.org_id || 'org_moglix') && a.ozonetel_campaign === f.name);
  if (!body.enabled && used.length) return fail(res, 409, `${used.length} agent(s) call through this flow. Move them to another flow first.`);
  f.enabled = !!body.enabled; json(res, 200, flowRow(f));
});

// ── Data: what is kept, where, and which outside rules limit it ─────────────
// Echo's own setting is clamped by every rule it cannot change: a storage
// lock sets the shortest time, a lifecycle rule the longest. In production
// these are read from the bucket (GetObjectLockConfiguration,
// GetBucketLifecycleConfiguration) and from the provider account.
function dataPolicy(org) {
  const tp = integrationView(org).find((i) => i.kind === 'telephony' && i.status === 'connected');
  return [
    { key: 'recordings', setting: 'recordings_days', label: 'Call recordings', where: `Amazon S3 bucket echo-recordings-${org.replace('org_', '')} (ap-south-1)`,
      rules: [
        { source: 'S3 Object Lock', kind: 'min', days: 30, detail: 'Governance mode, 30 days. A recording cannot be deleted sooner.' },
        { source: 'S3 lifecycle rule "expire-recordings"', kind: 'max', days: 180, detail: 'S3 deletes recordings 180 days after upload, whatever is set here.' },
        ...(tp ? [{ source: `${tp.label} account`, kind: 'copy', days: null, detail: `${tp.label} keeps its own copy under your account plan. Delete it in the ${tp.label} console.` }] : []),
      ] },
    { key: 'transcripts', setting: 'transcripts_days', label: 'Transcripts and answers', where: 'Echo database',
      rules: [{ source: 'Database backups', kind: 'copy', days: 35, detail: 'Daily backups are kept 35 days, so deleted text leaves backups 35 days later.' }] },
    { key: 'results', setting: 'results_days', label: 'Uploaded files and results files', where: `Amazon S3 bucket echo-files-${org.replace('org_', '')} (ap-south-1)`,
      rules: [{ source: 'S3 lifecycle rule "expire-files"', kind: 'max', days: 365, detail: 'S3 deletes files 365 days after upload.' }] },
    { key: 'reference', setting: 'reference_days', label: 'Reference files', where: 'Echo temporary storage',
      rules: [{ source: 'Echo limit for temporary files', kind: 'max', days: 30, detail: 'Reference files are never kept longer than 30 days.' }] },
    { key: 'call_log', setting: null, label: 'Call log (who, when, call status, cost)', where: 'Echo database',
      rules: [{ source: 'Billing and audit', kind: 'min', days: 730, detail: 'Kept 2 years for billing and disputes. No recording or words are in it.' }] },
  ].map((d) => {
    const min = Math.max(1, ...d.rules.filter((r) => r.kind === 'min').map((r) => r.days));
    const max = Math.min(3650, ...d.rules.filter((r) => r.kind === 'max').map((r) => r.days));
    return { ...d, min, max, checked_at: nowIso() };
  });
}
on('GET', '/api/orgs/:org/data-policy', ({ res, p }) => json(res, 200, dataPolicy(p.org)));

on('GET', '/api/orgs/:org/settings', ({ res, p }) => json(res, 200, settingsOf(p.org)));
on('PUT', '/api/orgs/:org/settings', ({ res, p, body }) => {
  const cur = settingsOf(p.org);
  for (const k of ['workspace', 'telephony', 'calling_defaults', 'data']) if (body[k]) cur[k] = { ...cur[k], ...body[k] };
  if (cur.telephony.no_reply_under_seconds) setNoReplyUnder(cur.telephony.no_reply_under_seconds);
  json(res, 200, cur);
});

// Metrics and calls
on('GET', '/api/metrics', ({ res, q }) => {
  // The live Overview sends `since` (period start) instead of `days`; both work.
  const since = Date.parse(q.get('since') || '');
  const days = since ? Math.max(1, Math.ceil((Date.now() - since) / 86400000)) : Number(q.get('days') || 30);
  json(res, 200, { ...metrics(days, orgOf(q), q.get('agent') || ''), call_status: callStatus(scopedLog(q)) });
});
// Calling report: the dashboard, the rows behind any box, and the 14-column export (all with the same scope).
on('GET', '/api/report', ({ res, q }) => {
  // The call log's search and column filters scope the whole report, so a multi-select pick changes the funnel too.
  const org = orgOf(q); const all = filterRows(reportRows(org), logFilters(q)); const sc = reportScope(q);
  const agentsAll = agentChoices(all.filter((r) => r.campaign_id !== 'console'), sc);
  json(res, 200, callingReport(all, sc, { workspace: ORGS.find((o) => o.org_id === org)?.org_name || 'Moglix', agentsAll, unitsAvailable: unitsFor(scopeRows(all, { ...sc, agents: [] }), echoAgentsMeta(org)) }));
});
// One call page: every call list opens this, by report row id (a call id, or "campaign:contact" for rows without a call).
function findReportRow(org, id) { const rows = reportRows(org); return { rows, row: rows.find((r) => r.id === id || `${r.campaign_id}:${r.primary_id}` === id || r.call_id === id) }; }
function maskPhone(phone) {
  const s = String(phone || '').trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (digits.length <= 4) return '••••';
  const last4 = digits.slice(-4);
  const sp = s.indexOf(' ');
  const cc = s.startsWith('+') ? (sp > 0 && sp <= 4 ? s.slice(0, sp).trim() : s.slice(0, 3)) + ' ' : '';
  const ccDigits = cc.replace(/\D/g, '').length;
  const dots = '•'.repeat(Math.max(4, digits.length - 4 - ccDigits));
  return `${cc}${dots} ${last4}`.trim();
}
function callDetail(org, id) {
  const { rows, row } = findReportRow(org, id); if (!row) return null;
  const c = campaigns.find((k) => k.campaign_id === row.campaign_id); const x = c?.contacts.find((k) => k.primary_id === row.primary_id);
  const call = row.call_id ? callById(row.call_id) : null; const agent = agentByKey(row.agent_key);
  const labels = new Map((agent?.output_variables || []).map((v) => [v.key, v.label || v.key]));
  const outs = x?.outputs || call?.outputs || {};
  const ctx = x?.context || call?.context || {};
  const sec = securityView(org);
  const curU = me();
  const curMeta = curU ? userMetaFor(org, curU) : null;
  const piiCats = agent?.pii_config?.inherit === false ? (agent.pii_config.categories || []) : (sec.pii_categories || []);
  const policyRedacted = agent?.pii_config?.inherit === false
    ? piiCats.includes('phone_number')
    : Boolean(sec.pii_redaction && (sec.mask_numbers_for_viewers || piiCats.includes('phone_number')));
  const userCannotViewPii = curMeta && !curU.platform_admin && curMeta.view_pii === false;
  const piiRedacted = policyRedacted || userCannotViewPii;
  const enrs = agent ? agentEnrichments(agent) : [];
  let enrichment = null;
  if (enrs.length) {
    const matched = enrs.find((e) => e.lookup_key && ctx[e.lookup_key] !== undefined && String(ctx[e.lookup_key]).trim() !== '') || enrs[0];
    if (matched) {
      enrichment = {
        used: true,
        field: matched.lookup_key || 'supplier_id',
        value: String(ctx[matched.lookup_key] ?? row.primary_id ?? ''),
        name: matched.name || 'Input Enrichment',
        mode: matched.mode === 'fanout' ? 'fanout' : 'single',
        enriched_fields: [
          ...(matched.common_fields || []),
          ...(matched.mode === 'fanout' ? (matched.fanout_fields || []) : []),
        ],
      };
    }
  } else if ((ctx.supplier_id || ctx.plant_id) && agent?.data_enrichment?.enabled) {
    const fk = ctx.plant_id ? 'plant_id' : 'supplier_id';
    enrichment = {
      used: true,
      field: fk,
      value: String(ctx[fk] || row.primary_id || ''),
      name: agent.data_enrichment.name || 'Input Enrichment',
      mode: agent.data_enrichment.mode === 'fanout' ? 'fanout' : 'single',
      enriched_fields: [
        ...(agent.data_enrichment.common_fields || []),
        ...(agent.data_enrichment.mode === 'fanout' ? (agent.data_enrichment.fanout_fields || []) : []),
      ],
    };
  }
  const safeId = String(row.call_id || row.id || 'call').replace(/[^A-Za-z0-9_-]+/g, '_');
  return { ...row, ...neighbours(rows, row), email: row.email, dials_count: (x?.attempts_detail || []).length || (call ? 1 : 0),
    pii_redacted: piiRedacted,
    display_phone: piiRedacted ? maskPhone(row.phone) : row.phone,
    enrichment,
    files: {
      has_recording: !!(call && call.duration_seconds),
      has_transcript: (call?.events || []).some((e) => e.kind === 'AGENT_TURN' || e.kind === 'USER_TURN'),
      input_file_name: `${safeId}_input_before_conversion.xlsx`,
      output_file_name: `${safeId}_output_after_conversion.xlsx`,
    },
    answers: Object.entries(outs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => ({
      key: k,
      label: labels.get(k) || k.replace(/_/g, ' '),
      value: Array.isArray(v)
        ? (v.every((item) => item && typeof item === 'object')
            ? `${v.length} row${v.length === 1 ? '' : 's'} recorded (${v.map((item) => Object.entries(item).filter(([ak, av]) => ak !== 'row' && av !== '' && av != null).slice(0, 2).map(([, av]) => String(av).replace(/_/g, ' ')).join(': ')).filter(Boolean).join(' · ')})`
            : v.join(', '))
        : typeof v === 'object' ? JSON.stringify(v) : String(v),
    })),
    inputs: Object.entries(ctx).filter(([, v]) => v !== '' && v != null && typeof v !== 'object').map(([k, v]) => ({ key: k, value: String(v) })),
    transcript: (call?.events || []).filter((e) => e.kind === 'AGENT_TURN' || e.kind === 'USER_TURN').map((e) => ({ who: e.kind === 'AGENT_TURN' ? 'Agent' : 'Caller', text: e.text, at: e.ts || null })),
    has_audio: !!(call && call.duration_seconds), audio_path: call && call.duration_seconds ? `/webrtc/recording/${call.call_id}` : null,
    dials: (x?.attempts_detail || []).map((a, i) => {
      const result = a.outcome ? (OUTCOMES[a.outcome]?.label || a.outcome) : '';
      const seen = new Set(result ? [result.toLowerCase()] : []);
      const prov = [];
      for (const v of a.provider ? [a.provider.Status, a.provider.DialStatus, a.provider.CustomerStatus] : []) {
        const s = String(v || '').trim();
        if (!s || seen.has(s.toLowerCase())) continue;
        seen.add(s.toLowerCase());
        prov.push(s);
      }
      return { n: i + 1, at: a.started_at, ring_seconds: a.ring_seconds ?? null, talk_seconds: a.stream?.connected ? a.talk_seconds ?? null : 0, result, provider: prov.join(' · ') };
    }),
    rows: x?.items?.length ? rowStates(c, x).map((r) => ({ n: r.n, row: r.row, say: r.say, state: r.state, state_label: ROW_STATES[r.state], saved_second: r.saved_second, answer: r.answer || {} })) : [],
    goal_evaluation: agent?.goal_config ? evaluateCallGoals(agent.goal_config, outs, ctx) : null,
    timeline: [], outcome_options: ANSWERED_REASONS, product: 'echo' };
}
// ── Shared screens (phase 3): campaigns, follow ups, new campaign. Same paths and shapes as the Clarix mock. ──
function campaignGoalsPayload(cObj) {
  if (!cObj) return { campaign_goals: [], call_goals_summary: { positive: 0, partial: 0, negative: 0 } };
  const agent = agentByKey(cObj.agent);
  if (!agent?.goal_config) return { campaign_goals: [], call_goals_summary: { positive: 0, partial: 0, negative: 0 } };
  const call_goals_summary = { positive: 0, partial: 0, negative: 0 };
  const records = (cObj.contacts || []).map((x) => {
    const rep = reportRow(cObj, x);
    const answered = rep.call_status === 'Answered';
    let cgOutcome = null;
    if (answered && rep.status_reason !== 'Success: Callback requested' && x.outputs && Object.keys(x.outputs).length) {
      const ev = evaluateCallGoals(agent.goal_config, x.outputs, x.context || {});
      cgOutcome = ev.overall;
      if (cgOutcome && cgOutcome in call_goals_summary) call_goals_summary[cgOutcome] += 1;
    }
    return {
      call_id: x.call_id || `${cObj.campaign_id}:${x.primary_id}`,
      caller_name: x.name || '',
      phone: x.phone || '',
      answered,
      outputs: x.outputs || {},
      inputs: x.context || {},
      call_goal_outcome: cgOutcome,
    };
  });
  return {
    campaign_goals: evaluateCampaignGoals(agent.goal_config, records),
    call_goals_summary,
  };
}
const campaignScope = (q) => ({ from: q.get('from') || null, to: q.get('to') || null, state: q.get('state') || 'all', q: q.get('q') || '' });
on('GET', '/api/report/campaigns', async ({ res, q }) => {
  await releaseDue();
  hookApi.tick();
  const org = orgOf(q);
  const all = reportRows(org); const metas = statsByAgent(echoAgentsMeta(org));
  const sourceOf = (c) => (campaignById(c.campaign_id)?.hook ? 'hook' : 'sheet');
  const wanted = q.get('source') || '';
  const list = filterCampaigns(campaignSummaries(all), campaignScope(q)).filter((c) => !wanted || sourceOf(c) === wanted).map((c) => ({
    ...c,
    source: sourceOf(c),
    hook_mode: campaignById(c.campaign_id)?.hook?.mode,
    stats: campaignStats(all.filter((r) => r.campaign_id === c.campaign_id), metas.find((m) => m.agent === c.agent_key)?.stats || []),
    ...campaignGoalsPayload(campaignById(c.campaign_id)),
  }));
  const skip = Number(q.get('skip') || 0), limit = Number(q.get('limit') || 20);
  json(res, 200, { rows: list.slice(skip, skip + limit), total: list.length, running: list.filter((c) => c.status === 'Running').length });
});
on('GET', '/api/report/campaigns/:id', ({ res, p, q }) => {
  const rows = reportRows(orgOf(q)); const c = campaignSummaries(rows).find((x) => x.campaign_id === p.id);
  const cObj = campaignById(p.id);
  c ? json(res, 200, {
    ...c,
    ...campaignGoalsPayload(cObj),
    ...(cObj?.hook ? { source: 'hook', hook_requests: hookApi.requestsOf(cObj) } : {}),
    stopped_by: cObj?.stopped_by || null,
    stopped_at: cObj?.stopped_at || null,
    columns: campaignColumns(rows.filter((r) => r.campaign_id === p.id)),
  }) : fail(res, 404, 'Campaign not found');
});
on('POST', '/api/report/campaigns/:id/stop', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  c.stopped = true; Object.assign(c, { stopped_by: signedInEmail, stopped_at: nowIso() });
  let n = 0; for (const x of c.contacts) if (['pending', 'queued', 'dialled', 'scheduled', 'retry_scheduled'].includes(x.status)) { x.status = 'cancelled'; x.reason = 'not_dialled_stopped'; n += 1; }
  json(res, 200, { stopped: n });
});
// Pause holds every call not yet placed, retries that come due included; Resume places them again with the same rows and attempts.
on('POST', '/api/report/campaigns/:id/pause', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  if (campaignStatus(c) !== 'running' || !pauseCampaign(p.id, signedInEmail)) return fail(res, 409, 'Only a running campaign can be paused');
  c.paused = true; json(res, 200, { paused: true });
});
on('GET', '/api/report/follow-ups', ({ res, q }) => json(res, 200, followUpRows(scopeRows(reportRows(orgOf(q)), reportScope(q)), q.get('tab') || 'callback', q.get('show') || 'open')));
on('POST', '/api/report/follow-ups/:id', ({ res, p, body }) => json(res, 200, followUpAction(p.id, body?.action || 'open', signedInEmail)));
// New campaign: pick an agent, get its template, check the file, start.
on('GET', '/api/report/new-campaign/agents', ({ res, q }) => json(res, 200, agents.filter((a) => (a.org_id || 'org_moglix') === orgOf(q) && a.ozonetel_campaign)
  .map((a) => ({ key: a.key, label: a.label, description: a.description || 'Calls the contacts in your sheet and records what they say.', inputs: a.input_variables.map((v) => v.key) }))));
on('GET', '/api/report/new-campaign/template.xlsx', ({ res, q }) => { const a = agentByKey(q.get('agent')); if (!a) return fail(res, 404, 'Agent not found'); file(res, writeXlsx(templateRows(a), 'Contacts'), XLSX, `${a.key}_template.xlsx`); });
function newCampaignRows(a, form) {
  const table = readTable(form.file.filename || 'f.xlsx', form.file.content); const [headers, ...data] = table; const proposal = proposeMapping(a, headers);
  const org = a?.org_id || 'org_moglix';
  // The upload check fixes what it can (extra commas, stray quotes), warns on a PO listed twice, filters out non-scope rows (e.g. non-acceptance on Saaniya), and stops only rows it cannot call.
  const rows = data.filter((r) => r.some((v) => String(v ?? '').trim())).map((r, i) => {
    const check = checkUploadRow(Object.fromEntries(proposal.filter((m) => m.index !== null).map((m) => [m.column, String(r[m.index] ?? '').trim()])));
    const skipped_reason = check.is_dummy ? null : skipReasonForRow(a, check.ctx);
    const x = fileRow(a, check.ctx, i + 1);
    if (skipped_reason) {
      x.skipped_reason = skipped_reason;
      x.bad = null;
    } else {
      if (!x.bad && check.error) x.bad = check.error.note;
      const dn = x.bad ? null : onDnc(x.ctx[phoneKeyOf(a)] || x.phone, org); if (dn) x.bad = `On your do-not-call list: ${dn.reason}`;
      const reg = x.bad ? null : registerCheck(x.ctx[phoneKeyOf(a)] || x.phone, org).hit;
      if (reg?.action === 'block') { x.bad = reg.note; check.error = { kind: 'register', field: 'phone', note: reg.note }; } else if (reg) check.warnings.push({ kind: 'register', field: 'phone', note: reg.note });
      if (x.bad && !check.error) check.error = { kind: 'phone', field: 'phone', note: x.bad };
    }
    return { ...x, check };
  });
  return { headers, proposal, rows };
}
function sheetFor(a, r, filename, injectDummy = true) {
  const org = a?.org_id || 'org_moglix';
  const testNums = testNumbersOf(org);
  const seen = new Set(); const bad = []; const skipped = []; let tests = 0, dummies = 0;
  const isGrouped = planOf(a).mode === 'group';
  for (const x of r.rows) {
    if (x.check?.is_dummy) { dummies += 1; continue; }
    if (x.skipped_reason) {
      skipped.push({ row: x.row + 1, reason: x.skipped_reason, supplier_id: x.ctx?.supplier_id || '', spo_id: x.ctx?.spo_id || '' });
      continue;
    }
    const why = x.bad || (!isGrouped && seen.has(x.phone) ? 'Same phone number as an earlier row' : null);
    if (why) { x.bad = why; bad.push({ row: x.row + 1, reason: why }); }
    else if (testNums.has(normalisePhone(x.phone))) { tests += 1; x.test = true; }
    seen.add(x.phone);
  }
  const columns = r.proposal.map((m) => ({ key: m.column, label: m.header || m.column }));
  const items = r.rows.map((x) => ({
    row: x.row + 1, is_dummy: !!x.check?.is_dummy, bad: x.check?.is_dummy || x.skipped_reason ? null : x.bad,
    skipped_reason: x.skipped_reason || null, test: !!x.test, check: x.check,
    cells: Object.fromEntries(r.proposal.map((m) => [m.column, String(x.check?.ctx?.[m.column] ?? '')])),
  }));
  if (injectDummy && !items.some((i) => i.is_dummy)) {
    const cells = buildDummyRow(columns.map((c) => c.key), org === 'org_pi');
    items.unshift({ row: 0, cells, check: checkUploadRow(cells), is_dummy: true, bad: null, test: false });
  }
  const live = r.rows.filter((x) => !x.check?.is_dummy);
  const active = live.filter((x) => !x.skipped_reason);
  const conversion = live.length
    ? runInputConverter(a, live.map((x) => x.ctx), a.converters?.input || {}, { enrichments: agentEnrichments(a) })
    : null;
  return { file: filename, rows: live.length, will_dial: active.length - bad.length - tests,
    skipped: skipped.length, skipped_rows: skipped,
    calls: groupRows(a, active.filter((x) => !x.bad)).length, bad, tests, dummies,
    conversion,
    matched: r.proposal.filter((m) => m.index !== null).map((m) => m.column), missing: r.proposal.filter((m) => m.index === null && !m.optional).map((m) => m.column), columns,
    fixed: active.filter((x) => x.check?.fixes.length && !x.bad).map((x) => ({ row: x.row + 1, notes: x.check.fixes.map((f) => f.note) })),
    warnings: active.filter((x) => x.check?.warnings.length && !x.bad).map((x) => ({ row: x.row + 1, notes: x.check.warnings.map((f) => f.note) })),
    note: uploadNote(a.label, active.map((x) => x.check), live.length), countries: countriesOf(active.map((x) => x.ctx[phoneKeyOf(a)] || x.phone), org),
    ...presentSheet(items) };
}
on('POST', '/api/report/new-campaign/check', ({ res, q, req, raw }) => {
  const a = agentByKey(q.get('agent')); if (!a) return fail(res, 400, 'Pick an agent'); const form = multipart(req, raw); if (!form.file?.content) return fail(res, 400, 'Choose a file');
  let r; try { r = newCampaignRows(a, form); } catch { return fail(res, 400, 'Could not read that spreadsheet'); }
  const resObj = sheetFor(a, r, form.file.filename);
  const org = orgOf(q);
  const w = credits.view(org);
  const estimated_minutes = Math.max(1, Math.round((resObj.calls || 0) * 2.5));
  json(res, 200, {
    ...resObj,
    estimated_minutes,
    estimated_credits: estimated_minutes * (w.minutes_rate || 6),
    wallet: {
      balance: w.balance,
      minutes_remaining: w.minutes_remaining,
      low: w.low,
      low_minutes_at: w.low_minutes_at,
    },
  });
});
on('POST', '/api/report/new-campaign/recheck', ({ res, q, body }) => {
  const a = agentByKey(q.get('agent')); if (!a) return fail(res, 400, 'Pick an agent');
  const keys = a.input_variables.map((v) => v.key);
  const data = Array.isArray(body?.rows) ? body.rows : [];
  const headers = keys;
  const table = [headers, ...data.map((row) => keys.map((k) => String(row?.cells?.[k] ?? '')))];
  const form = { file: { filename: 'edited.csv', content: Buffer.from(table.map((line) => line.map((c) => /[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c).join(',')).join('\n'), 'utf8') } };
  let r; try { r = newCampaignRows(a, form); } catch { return fail(res, 400, 'Could not read those rows'); }
  json(res, 200, sheetFor(a, r, 'edited.csv', false));
});
// Calling rules per country (Settings): hours by weekday, rest days, holidays, the do-not-call register. Retries obey them.
on('GET', '/api/report/calling-rules', ({ res, q }) => json(res, 200, { countries: allCountryRules(orgOf(q)) }));
on('PUT', '/api/report/calling-rules/:code', ({ res, p, q, body }) => { const r = setCountryRule(p.code, body, orgOf(q)); r ? json(res, 200, r) : fail(res, 404, 'Unknown country'); });
on('POST', '/api/report/calling-rules/:code/reset', ({ res, p, q }) => json(res, 200, resetCountryRule(p.code, orgOf(q))));
on('POST', '/api/report/retry-rules/preview', ({ res, q, body }) => json(res, 200, retryPreview(cleanRule(body?.rule), String(body?.country || 'IN'), null, body?.start_hour, orgOf(q))));

on('GET', '/api/report/new-campaign/tips', ({ res, q }) => { const a = agentByKey(q.get('agent')); a ? json(res, 200, agentTips(a.label, a.input_variables.map((v) => v.key))) : fail(res, 404, 'Agent not found'); });
// Retry rules per agent: how often and when a row that was not reached is called again.
const cleanRule = (b) => cleanRetryRule(b);
on('GET', '/api/report/retry-rules', ({ res, q }) => json(res, 200, { schedules: RETRY_SCHEDULES, agents: agents.filter((a) => (a.org_id || 'org_moglix') === orgOf(q) && a.ozonetel_campaign)
  .map((a) => { const rule = retryRuleOf(a.key); return { agent: a.key, label: a.label, rule, gaps: retryGaps(rule) }; }) }));
on('PUT', '/api/report/retry-rules/:agent', ({ res, p, body }) => { if (!agentByKey(p.agent)) return fail(res, 404, 'Agent not found'); const rule = cleanRule(body); retryRules.set(p.agent, rule);
  json(res, 200, { agent: p.agent, rule, gaps: retryGaps(rule), example: retryPlan(rule, new Date().toISOString()) }); });
// Slots a campaign can start in (per country, free or taken on the agent's line), a rough finish time, and bad rows as a spreadsheet.
const planAgents = (q) => agents.filter((a) => (a.org_id || 'org_moglix') === orgOf(q) && a.ozonetel_campaign).map((a) => ({ key: a.key, label: a.label }));
on('GET', '/api/report/new-campaign/slots', ({ res, q }) => {
  if (!agentByKey(q.get('agent'))) return fail(res, 400, 'Pick an agent');
  json(res, 200, slotsFor({ agents: planAgents(q), agent: q.get('agent'), country: q.get('country') || 'IN', date: q.get('date') || '', org: orgOf(q) }));
});
on('POST', '/api/report/new-campaign/estimate', ({ res, q, body }) => {
  const startMs = !body?.when || body.when === 'now' ? Date.now() : Date.parse(body.when); if (!Number.isFinite(startMs)) return fail(res, 400, 'Pick a valid start time');
  json(res, 200, estimateRun(Math.max(0, Number(body?.calls) || 0), startMs, String(body?.country || 'IN'), orgOf(q)));
});
on('POST', '/api/report/new-campaign/bad-rows.xlsx', ({ res, body }) => {
  const cols = Array.isArray(body?.columns) ? body.columns.map(String) : []; const rows = Array.isArray(body?.rows) ? body.rows : [];
  file(res, writeXlsx([['Row', 'Reason', ...cols], ...rows.map((r) => [r.row, r.reason, ...cols.map((c) => r.cells?.[c] ?? '')])], 'Rows with bad data'), XLSX, 'rows_with_bad_data.xlsx');
});
on('POST', '/api/report/new-campaign/start', ({ res, q, req, raw }) => {
  const a = agentByKey(q.get('agent')); if (!a) return fail(res, 400, 'Pick an agent'); const form = multipart(req, raw); if (!form.file?.content) return fail(res, 400, 'Choose a file');
  const org = orgOf(q);
  if (credits.view(org).balance <= 0) return fail(res, 402, 'The workspace is out of minutes/credits. Top up in Settings → Billing & Minutes to start calling.');
  let r; try { r = newCampaignRows(a, form); } catch { return fail(res, 400, 'Could not read that spreadsheet'); }
  const calls = sheetFor(a, r, form.file.filename, false).will_dial; if (!calls) return fail(res, 400, 'No valid calls in this file');
  const plan = planStart({ agents: planAgents(q), agent: a.key, label: a.label, calls, when: form.when, country: form.country || 'IN', org }); if (plan.error) return fail(res, 400, plan.error);
  if (plan.later) { pendingStarts.push({ at: Date.parse(plan.est.starts_at), run: () => launchCampaign(a, form, r) }); return json(res, 200, { campaign_id: null, dialled: 0, scheduled: true, ...plan.est }); }
  json(res, 200, { ...launchCampaign(a, form, r), scheduled: false, ...plan.est });
});
function splitSkippedAndActive(rows) {
  const live = rows.filter((x) => !x.check?.is_dummy);
  const active = live.filter((x) => !x.skipped_reason);
  const skipped = live.filter((x) => !!x.skipped_reason).map((x) => ({
    row: x.row,
    contact: x.ctx.supplier_name || x.ctx.contact_name || x.ctx.supplier_id || '',
    reason: x.skipped_reason,
    values: x.ctx,
  }));
  return { fileRowsCount: live.length, active, skipped };
}
function launchCampaign(a, form, r) {
  const c = { campaign_id: `${slug(a.label).replace(/_/g, '-')}-${randomUUID().slice(0, 8)}`, name: `${a.label} · ${form.file.filename}`, agent: a.key, org_id: a.org_id || 'org_moglix', provider: a.providers[0],
    source: 'internal', direction: 'outbound', description: 'New campaign', created_at: nowIso(), created_by: signedInEmail, file_name: form.file.filename, uploaded_by: signedInEmail, contacts: [], skipped_rows: [] };
  const { fileRowsCount, active, skipped } = splitSkippedAndActive(r.rows);
  c.file_rows = fileRowsCount;
  c.skipped_rows = skipped;
  c.contacts = markRepeats(a, groupRows(a, active).map((g) => contactFrom(a, g)));
  claimCampaign(c.campaign_id); campaigns.push(c);
  return { campaign_id: c.campaign_id, dialled: dialCampaign(c) };
}
function dsStart(a, csv, filename) {
  const form = { file: { filename, content: Buffer.from(csv, 'utf8') } }; const r = newCampaignRows(a, form);
  const c = { campaign_id: `${slug(a.label).replace(/_/g, '-')}-${randomUUID().slice(0, 8)}`, name: `${a.label} · ${filename.replace(/\.csv$/, '')}`, agent: a.key, org_id: a.org_id || 'org_moglix', provider: a.providers[0],
    source: 'data_source', direction: 'outbound', description: 'Scheduled from a data source', created_at: nowIso(), created_by: signedInEmail, file_name: filename.replace(/\.csv$/, ''), uploaded_by: signedInEmail, contacts: [], skipped_rows: [] };
  const { fileRowsCount, active, skipped } = splitSkippedAndActive(r.rows);
  c.file_rows = fileRowsCount;
  c.skipped_rows = skipped;
  c.contacts = markRepeats(a, groupRows(a, active).map((g) => contactFrom(a, g)));
  claimCampaign(c.campaign_id); campaigns.push(c);
  return { campaign_id: c.campaign_id, dialled: dialCampaign(c) };
}
// ── Agent data sources: connect a system, pick rows, group lines into calls, schedule runs (demo data) ──
const dsView = (a) => { const inputs = a.input_variables.map((v) => v.key); const setup = getSetup(a.key, inputs) || defaultSetup(inputs);
  return { agent: a.key, label: a.label, inputs, outputs: a.output_variables.map((v) => v.key), setup, saved: hasSetup(a.key), runs: runsOf(a.key), next_runs: nextRuns(setup.schedule),
    connector_name: (CONNECTORS.find((c) => c.key === setup.connector) || {}).name || '', webhook_url: webhookUrl('https://hooks.echo.example', a.key), filter_ops: FILTER_OPS, columns: SOURCE_COLUMNS() }; };
on('GET', '/api/report/data-sources/catalog', (ctx) => json(ctx.res, 200, { connectors: CONNECTORS }));
on('GET', '/api/report/data-sources/:agent', (ctx) => { const a = agentByKey(ctx.p.agent); a ? json(ctx.res, 200, dsView(a)) : fail(ctx.res, 404, 'Agent not found'); });
on('PUT', '/api/report/data-sources/:agent', (ctx) => { const a = agentByKey(ctx.p.agent); if (!a) return fail(ctx.res, 404, 'Agent not found'); saveSetup(a.key, ctx.body || {}); json(ctx.res, 200, dsView(a)); });
on('POST', '/api/report/data-sources/test', (ctx) => json(ctx.res, 200, testConnection(ctx.body || {})));
on('POST', '/api/report/data-sources/:agent/preview', (ctx) => { const a = agentByKey(ctx.p.agent); if (!a) return fail(ctx.res, 404, 'Agent not found');
  const cfg = ctx.body || {}; const b = buildCalls(a.key, cfg, a.input_variables.map((v) => v.key)); json(ctx.res, 200, { ...b, total_calls: b.calls.length, calls: b.calls.slice(0, 6), write_back: writeBackPreview(cfg, b.calls), next_runs: nextRuns(cfg.schedule) }); });
on('POST', '/api/report/data-sources/:agent/run', async (ctx) => { const a = agentByKey(ctx.p.agent); if (!a) return fail(ctx.res, 404, 'Agent not found');
  const cfg = getSetup(a.key, a.input_variables.map((v) => v.key)); if (!cfg?.connector) return fail(ctx.res, 400, 'Connect a data source first');
  const b = buildCalls(a.key, cfg, a.input_variables.map((v) => v.key)); if (!b.calls.length) { addRun(a.key, { by: ctx.body?.by || 'Run now', read: b.read, after_filters: b.after_filters, calls: 0, status: 'Nothing to call' }); return json(ctx.res, 200, { campaign_id: null, dialled: 0, ...b, calls: [] }); }
  const name = `${(CONNECTORS.find((c) => c.key === cfg.connector) || {}).name || 'Source'} run ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}.csv`;
  const r = await dsStart(a, callsCsv(a.input_variables.map((v) => v.key), b.calls), name); markCalled(a.key, b.calls);
  addRun(a.key, { by: ctx.body?.by || 'Run now', read: b.read, after_filters: b.after_filters, calls: b.calls.length, campaign_id: r.campaign_id, status: 'Started' });
  json(ctx.res, 200, { ...r, read: b.read, after_filters: b.after_filters, calls: b.calls.length }); });
const ME = () => signedInEmail;
// ── Wave 1: do-not-call list, alerts and pausing, call handling, re-running answers, call diagnostics ──
on('GET', '/api/report/dnc', (ctx) => { const org = orgOf(ctx.q); dncScan(reportRows(org), org); json(ctx.res, 200, dncView(ctx.q.get("q") || "", org)); });
on('POST', '/api/report/dnc', (ctx) => { const org = orgOf(ctx.q); const r = dncAdd(ctx.body || {}, ME(), org); r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, dncView("", org)); });
on('POST', '/api/report/dnc/remove', (ctx) => { const org = orgOf(ctx.q); const r = dncRemove(ctx.body?.phone, ctx.body?.reason, ME(), org); r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, dncView("", org)); });
on('PUT', '/api/report/dnc/settings', (ctx) => { const org = orgOf(ctx.q); setDncAuto(ctx.body?.auto, org); json(ctx.res, 200, dncView("", org)); });
on('GET', '/api/report/alerts', (ctx) => { campaignSummaries(reportRows(orgOf(ctx.q))); json(ctx.res, 200, alertsView()); });
on('PUT', '/api/report/alerts', (ctx) => { saveAlerts(ctx.body?.rules); campaignSummaries(reportRows(orgOf(ctx.q))); json(ctx.res, 200, alertsView()); });
on('POST', '/api/report/campaigns/:id/resume', (ctx) => {
  const mine = reportRows(orgOf(ctx.q)).filter((r) => r.campaign_id === ctx.p.id && r.call_status && !['Bad data', 'Internal test call', 'In progress'].includes(r.call_status));
  const camp = campaignById(ctx.p.id); if (!camp) return fail(ctx.res, 404, 'Campaign not found');
  if (credits.view(camp.org_id || orgOf(ctx.q)).balance <= 0) return fail(ctx.res, 402, 'The workspace is out of minutes/credits. Top up in Settings → Billing & Minutes to resume calling.');
  const wasPaused = camp.paused || resumeCampaign(ctx.p.id, mine.length);
  if (!wasPaused) return fail(ctx.res, 400, 'This campaign is not paused');
  camp.paused = false;
  resumeCampaign(ctx.p.id, mine.length);
  const due = (camp.contacts || []).filter((x) => x.status === 'pending' || x.status === 'queued' || x.status === 'retry_scheduled');
  due.forEach((row, i) => setTimeout(() => placeCampaignCall(camp, row), (500 + i * 800) * WAIT_SCALE));
  json(ctx.res, 200, { resumed: true, requeued: due.length });
});
on('GET', '/api/report/call-handling/:agent', (ctx) => { const a = agentByKey(ctx.p.agent); a ? json(ctx.res, 200, { agent: ctx.p.agent, label: a.label, inputs: a.input_variables.map((v) => v.key), handling: handlingOf(ctx.p.agent) }) : fail(ctx.res, 404, 'Agent not found'); });
on('PUT', '/api/report/call-handling/:agent', (ctx) => { const a = agentByKey(ctx.p.agent); if (!a) return fail(ctx.res, 404, 'Agent not found'); saveHandling(ctx.p.agent, ctx.body || {}); json(ctx.res, 200, { agent: ctx.p.agent, label: a.label, inputs: a.input_variables.map((v) => v.key), handling: handlingOf(ctx.p.agent) }); });
on('POST', '/api/report/calls/rerun', (ctx) => { const q = ctx.q; const list = filterRows(rowsInBox(scopeRows(reportRows(orgOf(ctx.q)), reportScope(ctx.q)), q.get('box') || 'uploaded'), logFilters(q)); json(ctx.res, 200, rerunAnswers(list, ME())); });
on('GET', '/api/report/call/:id/diagnostics', (ctx) => { const d = callDetail(orgOf(ctx.q), ctx.p.id); const row = findReportRow(orgOf(ctx.q), ctx.p.id).row; const ag = agentByKey(row?.agent_key || d?.agent); d ? json(ctx.res, 200, diagnosticsOf({ ...d, agent_key: row?.agent_key, engine: ag?.engine })) : fail(ctx.res, 404, 'Call not found'); });

// ── Wave 2: quality checks, persona tests, versions and the A/B split, contact memory ──
on('GET', '/api/report/quality/:agent', (ctx) => { const a = agentByKey(ctx.p.agent); a ? json(ctx.res, 200, qaScorecard(reportRows(orgOf(ctx.q)), ctx.p.agent, a.label)) : fail(ctx.res, 404, 'Agent not found'); });
on('PUT', '/api/report/quality/:agent', (ctx) => { const a = agentByKey(ctx.p.agent); if (!a) return fail(ctx.res, 404, 'Agent not found'); saveQa(ctx.p.agent, ctx.body || {}); json(ctx.res, 200, qaScorecard(reportRows(orgOf(ctx.q)), ctx.p.agent, a.label)); });
on('GET', '/api/report/tests/:agent', (ctx) => json(ctx.res, 200, testsView(ctx.p.agent)));
on('POST', '/api/report/tests/:agent/run', (ctx) => json(ctx.res, 200, runTests(ctx.p.agent, ctx.body?.ids || [], ctx.body?.version)));
on('POST', '/api/report/tests/:agent/from-calls', (ctx) => { const a = agentByKey(ctx.p.agent); if (!a) return fail(ctx.res, 404, 'Agent not found'); const r = scenariosFromCalls(reportRows(orgOf(ctx.q)), ctx.p.agent, a.label); json(ctx.res, 200, { ...testsView(ctx.p.agent), added: r.added }); });
on('GET', '/api/report/versions/:agent', (ctx) => { const a = agentByKey(ctx.p.agent); a ? json(ctx.res, 200, versionsView(reportRows(orgOf(ctx.q)), ctx.p.agent, a.label)) : fail(ctx.res, 404, 'Agent not found'); });
on('PUT', '/api/report/versions/:agent/draft', (ctx) => { const a = agentByKey(ctx.p.agent); if (!a) return fail(ctx.res, 404, 'Agent not found'); saveDraft(ctx.p.agent, ctx.body || {}, ME()); json(ctx.res, 200, versionsView(reportRows(orgOf(ctx.q)), ctx.p.agent, a.label)); });
on('POST', '/api/report/versions/:agent/publish', (ctx) => { const a = agentByKey(ctx.p.agent); if (!a) return fail(ctx.res, 404, 'Agent not found'); const r = publishDraft(ctx.p.agent, ME()); r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, versionsView(reportRows(orgOf(ctx.q)), ctx.p.agent, a.label)); });
on('PUT', '/api/report/versions/:agent/split', (ctx) => { const a = agentByKey(ctx.p.agent); if (!a) return fail(ctx.res, 404, 'Agent not found'); const r = setSplit(ctx.p.agent, ctx.body || {}); r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, versionsView(reportRows(orgOf(ctx.q)), ctx.p.agent, a.label)); });
on('GET', '/api/report/call/:id/memory', (ctx) => { const org = orgOf(ctx.q); const row = findReportRow(org, ctx.p.id).row; row ? json(ctx.res, 200, memoryOf(reportRows(org), row, handlingOf(row.agent_key || row.agent).memory?.on !== false, org)) : fail(ctx.res, 404, 'Call not found'); });

// ── Wave 3: live calls, the telephony hub and slots, the copilot ──
on('GET', '/api/report/live', (ctx) => json(ctx.res, 200, { calls: liveCalls(reportRows(orgOf(ctx.q))), buyers: BUYER_LIST }));
on('POST', '/api/report/live/:id/:action', (ctx) => { const org = orgOf(ctx.q); const r = liveAction(reportRows(org), ctx.p.id, ctx.p.action, ctx.body || {}, ME(), org); r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, { ...r, calls: liveCalls(reportRows(org)) }); });
on('GET', '/api/report/telephony', (ctx) => json(ctx.res, 200, telephonyView(reportRows(orgOf(ctx.q)))));
on('POST', '/api/report/telephony/test', (ctx) => json(ctx.res, 200, testCarrier(ctx.body || {})));
on('POST', '/api/report/telephony/connect', (ctx) => { const r = connectCarrier(ctx.body || {}); r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, telephonyView(reportRows(orgOf(ctx.q)))); });
on('POST', '/api/report/telephony/:key/disconnect', (ctx) => { const r = disconnectCarrier(ctx.p.key); r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, telephonyView(reportRows(orgOf(ctx.q)))); });
on('PUT', '/api/report/telephony/slots', (ctx) => { saveSlots(ctx.body || {}); json(ctx.res, 200, telephonyView(reportRows(orgOf(ctx.q)))); });
on('POST', '/api/report/copilot', (ctx) => { const q = ctx.q; const list = filterRows(rowsInBox(scopeRows(reportRows(orgOf(ctx.q)), reportScope(ctx.q)), q.get('box') || 'uploaded'), logFilters(q)); json(ctx.res, 200, { ...copilotAnswer(list, ctx.body?.q), suggestions: COPILOT_SUGGESTIONS }); });

// ── Enterprise shell: bulk Action needed, Supplier 360, security center, audit log ──
on('POST', '/api/report/follow-ups/actions/bulk', (ctx) => { const b = ctx.body || {}; const ids = Array.isArray(b.ids) ? b.ids.slice(0, 500) : []; if (!ids.length) return fail(ctx.res, 400, 'Pick at least one row');
  const org = orgOf(ctx.q);
  for (const id of ids) { const r = actionAct(id, b, ME(), org); if (r.error) return fail(ctx.res, 400, r.error); } json(ctx.res, 200, { ok: ids.length }); });
on('GET', '/api/report/supplier/:phone', (ctx) => { const org = orgOf(ctx.q); const all = scopeRows(reportRows(org), reportScope(ctx.q)); if (isDeleted(ctx.p.phone, org)) return fail(ctx.res, 404, 'This contact was deleted');
  const acts = ['you', 'agent'].flatMap((lane) => actionNeeded(all, { lane, q: String(ctx.p.phone).replace(/\D/g, '').slice(-10), me: ME(), org }).rows);
  const v = supplierView(all, ctx.p.phone, acts, org); v ? json(ctx.res, 200, v) : fail(ctx.res, 404, 'No calls to this number'); });
on('GET', '/api/report/security', (ctx) => {
  const org = orgOf(ctx.q);
  const orgEmails = orgUsersEnriched(org).filter((u) => !u.platform_admin).map((u) => u.email);
  json(ctx.res, 200, { ...securityView(org), people: orgEmails.length ? orgEmails : PEOPLE });
});
// Team and access: org, sub-orgs, teams, people and roles. ?as= previews the screen as another person.
const accessAs = (q) => q.get('as') || accessActorFor(ME());
const accessReply = (ctx, r) => (r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, { ...accessView(accessAs(ctx.q)), note: r.note || '' }));
on('GET', '/api/report/access/me', (ctx) => json(ctx.res, 200, accessMe(ctx.req.headers['x-preview-as'], accessActorFor(ME()))));
on('GET', '/api/report/access', (ctx) => json(ctx.res, 200, accessView(accessAs(ctx.q))));
on('POST', '/api/report/access/:kind', (ctx) => accessReply(ctx, accessCreate(ctx.p.kind, ctx.body || {}, accessAs(ctx.q))));
on('PUT', '/api/report/access/:kind/:id', (ctx) => accessReply(ctx, accessUpdate(ctx.p.kind, ctx.p.id, ctx.body || {}, accessAs(ctx.q))));
on('DELETE', '/api/report/access/:kind/:id', (ctx) => accessReply(ctx, accessRemove(ctx.p.kind, ctx.p.id, accessAs(ctx.q))));
on('PUT', '/api/report/security', (ctx) => json(ctx.res, 200, saveSecurity(ctx.body || {}, orgOf(ctx.q))));
on('POST', '/api/report/security/sso/test', (ctx) => json(ctx.res, 200, testSso(ctx.body || {}, orgOf(ctx.q))));
on('POST', '/api/report/security/scim/token', (ctx) => json(ctx.res, 200, newScimToken(orgOf(ctx.q))));
on('POST', '/api/report/security/delete-contact', (ctx) => { const org = orgOf(ctx.q); const r = deleteContact(reportRows(org), ctx.body || {}, org); r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, r); });
const auditOpts = (q) => ({ q: q.get('q') || '', who: q.get('who') || 'all', area: q.get('area') || 'all', days: q.get('days') || 0 });
on('GET', '/api/report/audit', (ctx) => json(ctx.res, 200, auditView(auditOpts(ctx.q), orgOf(ctx.q))));
on('GET', '/api/report/audit/export.xlsx', (ctx) => { const d = auditView(auditOpts(ctx.q), orgOf(ctx.q)); const when = (v) => new Date(v).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata' });
  file(ctx.res, writeXlsx([AUDIT_COLUMNS.map(([, l]) => l), ...d.rows.map((e) => AUDIT_COLUMNS.map(([k]) => (k === "at" ? when(e.at) : e[k] ?? "")))], "Audit log"), XLSX, 'audit-log.xlsx'); });

// ── Action needed: what a person must do, beside what the agent will call again (lane, type, owner, search) ──
const anOpts = (q) => ({ lane: q.get('lane') || 'you', group: q.get('group') || 'all', kind: q.get('kind') || 'all', owner: q.get('owner') || 'all', q: q.get('q') || '', me: ME(), org: orgOf(q) });
on('GET', '/api/report/follow-ups/actions', (ctx) => json(ctx.res, 200, actionNeeded(scopeRows(reportRows(orgOf(ctx.q)), reportScope(ctx.q)), anOpts(ctx.q))));
on('POST', '/api/report/follow-ups/actions/:id', (ctx) => { const r = actionAct(ctx.p.id, ctx.body || {}, ME(), orgOf(ctx.q)); r.error ? fail(ctx.res, 400, r.error) : json(ctx.res, 200, r); });
on('GET', '/api/report/follow-ups/actions/export.xlsx', (ctx) => {
  const o = anOpts(ctx.q); const d = actionNeeded(scopeRows(reportRows(orgOf(ctx.q)), reportScope(ctx.q)), o); const g = Object.fromEntries(d.groups.map((x) => [x.key, x.label]));
  const lanes = { you: 'Action needed', agent: 'With the agent', done: 'Closed' }; const when = (v) => (v ? new Date(v).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata' }) : '');
  const cell = (r, k) => (k === 'lane' ? lanes[r.lane] : k === 'group' ? g[r.group] : k === 'closed' ? ({ done: 'Done', dismissed: 'Rejected' }[r.closed] || '') : k === 'last_call' || k === 'next_at' || k === 'since' ? when(r[k]) : r[k] ?? '');
  file(ctx.res, writeXlsx([ACTION_COLUMNS.map(([, l]) => l), ...d.rows.map((r) => ACTION_COLUMNS.map(([k]) => cell(r, k)))], "Action needed"), XLSX, `action-needed-${o.lane}.xlsx`);
});
on('GET', '/api/report/call/:id', ({ res, p, q }) => { const d = callDetail(orgOf(q), p.id); d ? json(res, 200, d) : fail(res, 404, 'Call not found'); });
on('GET', '/api/report/call/:id/input.xlsx', ({ res, p, q }) => {
  const { row } = findReportRow(orgOf(q), p.id);
  if (!row) return fail(res, 404, 'Call not found');
  const c = campaigns.find((k) => k.campaign_id === row.campaign_id);
  const x = c?.contacts.find((k) => k.primary_id === row.primary_id);
  const call = row.call_id ? callById(row.call_id) : null;
  const ctx = x?.context || call?.context || {};
  const rawList = x?.items?.length
    ? x.items.map((it) => ({ ...ctx, ...(it.values || it.ctx || {}) }))
    : [Object.keys(ctx).length ? ctx : { caller_name: row.caller_name || '', phone: row.phone || '' }];
  const cols = [...new Set(rawList.flatMap((r) => Object.keys(r || {}).filter((k) => !k.startsWith('_') && (typeof r[k] !== 'object' || r[k] === null))))];
  const safeId = String(row.call_id || row.id || 'call').replace(/[^A-Za-z0-9_-]+/g, '_');
  file(res, writeXlsx([cols, ...rawList.map((r) => cols.map((k) => r[k] ?? ''))], 'Input (Before Conversion)'), XLSX, `${safeId}_input_before_conversion.xlsx`);
});
on('GET', '/api/report/call/:id/output.xlsx', ({ res, p, q }) => {
  const { row } = findReportRow(orgOf(q), p.id);
  if (!row) return fail(res, 404, 'Call not found');
  const c = campaigns.find((k) => k.campaign_id === row.campaign_id);
  const x = c?.contacts.find((k) => k.primary_id === row.primary_id);
  const call = row.call_id ? callById(row.call_id) : null;
  const agent = agentByKey(row.agent_key);
  const safeId = String(row.call_id || row.id || 'call').replace(/[^A-Za-z0-9_-]+/g, '_');
  if (c && x) {
    const singleC = { ...c, contacts: [x], skipped_rows: [] };
    const fileRes = fileWithAnswers(singleC);
    const conv = runOutputConverter(agent, singleC, [], fileRes, agent?.converters?.output || {});
    if (conv.mode !== 'none' && Array.isArray(conv.sheet_views) && conv.sheet_views.length) {
      const sheet = conv.sheet_views.find((s) => /consolidated line|call report|all results|original_columns|results/i.test(s.name)) || conv.sheet_views[0];
      const cols = sheet.columns || [];
      const rows = sheet.rows || [];
      file(res, writeXlsx([cols, ...rows.map((r) => cols.map((k) => r[k] ?? ''))], sheet.name.slice(0, 31) || 'Output'), XLSX, `${safeId}_output_after_conversion.xlsx`);
      return;
    }
    if (Array.isArray(conv.rows) && conv.rows.length) {
      const cols = conv.columns || fileRes.head;
      file(res, writeXlsx([cols, ...conv.rows.map((r) => cols.map((k) => r[k] ?? ''))], 'Output (After Conversion)'), XLSX, `${safeId}_output_after_conversion.xlsx`);
      return;
    }
    file(res, writeXlsx([fileRes.head, ...fileRes.rows.map((r) => fileRes.head.map((k) => r[k] ?? ''))], 'Output (After Conversion)'), XLSX, `${safeId}_output_after_conversion.xlsx`);
    return;
  }
  const flatOuts = Object.fromEntries(Object.entries(call?.outputs || {}).map(([k, v]) => [k, typeof v === 'object' && v !== null ? JSON.stringify(v) : v]));
  const rec = { ...(call?.context || {}), caller_name: row.caller_name || '', call_status: row.call_status || '', status_reason: row.status_reason || '', summary: row.summary || '', ...flatOuts };
  const cols = Object.keys(rec);
  file(res, writeXlsx([cols, cols.map((k) => rec[k] ?? '')], 'Output (After Conversion)'), XLSX, `${safeId}_output_after_conversion.xlsx`);
});
// Next steps on the call page: the retry plan and WhatsApp / email messages (the demo records them, it does not send).
on('GET', '/api/report/call/:id/steps', ({ res, p, q }) => { const org = orgOf(q); const { row } = findReportRow(org, p.id); row ? json(res, 200, callSteps(row, org)) : fail(res, 404, 'Call not found'); });
on('POST', '/api/report/call/:id/messages', ({ res, p, q, body }) => { const org = orgOf(q); const { row } = findReportRow(org, p.id); if (!row) return fail(res, 404, 'Call not found');
  if (!String(body?.text || '').trim()) return fail(res, 400, 'Write a message first'); sendMessage(row, body, signedInEmail); json(res, 200, callSteps(row, org)); });
on('PATCH', '/api/report/call/:id/outcome', ({ res, p, q, body }) => {
  const { row } = findReportRow(orgOf(q), p.id); if (!row) return fail(res, 404, 'Call not found');
  const err = checkOutcomeChange(row, body); if (err) return fail(res, 400, err);
  const c = campaigns.find((k) => k.campaign_id === row.campaign_id); const target = c?.contacts.find((k) => k.primary_id === row.primary_id) || callById(row.call_id);
  target.outcome_override = { status_reason: body.status_reason, note: String(body.note || '').slice(0, 500), by: signedInEmail, at: nowIso() };
  json(res, 200, callDetail(orgOf(q), p.id));
});
// ── Custom stats per agent, column values, follow-up checklist, tasks (same in Echo and Clarix) ──
on('GET', '/api/report/agent-stats', ({ res, q }) => ((d) => json(res, 200, d))(statsByAgent(echoAgentsMeta(orgOf(q)))));
on('PUT', '/api/report/agent-stats/:agent', ({ res, p, q, body }) => {
  const a = echoAgentsMeta(orgOf(q)).find((x) => x.key === p.agent); if (!a) return ((c, m) => fail(res, c, m))(404, 'Agent not found');
  setAgentMetrics(a, body?.stats);
  ((d) => json(res, 200, d))(statsByAgent([a])[0]);
});
on('GET', '/api/report/calls/values', ({ res, q }) => {
  const column = q.get('column') || ''; const f = logFilters(q); delete f.cols[column];
  ((d) => json(res, 200, d))({ values: columnValues(filterRows(rowsInBox(scopeRows(reportRows(orgOf(q)), reportScope(q)), q.get('box') || 'uploaded'), f), column, q.get('vq') || '') });
});
on('GET', '/api/report/follow-ups/checklist', ({ res, q }) => ((d) => json(res, 200, d))(followChecklist(scopeRows(reportRows(orgOf(q)), reportScope(q)), q.get('show') || 'open', q.get('kind') || 'all')));
on('GET', '/api/report/follow-ups/export.xlsx', ({ res, q }) => {
  const list = followChecklist(scopeRows(reportRows(orgOf(q)), reportScope(q)), q.get('show') || 'open', q.get('kind') || 'all').rows;
  const cell = (r, k) => (k === 'call_date' ? (r.call_date ? new Date(r.call_date).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata' }) : '') : r[k] ?? '');
  ((b, t, n) => file(res, b, t, n))(writeXlsx([[...FOLLOW_COLUMNS.map(([, l]) => l), 'Done'], ...list.map((r) => [...FOLLOW_COLUMNS.map(([k]) => cell(r, k)), r.follow.state === 'done' ? 'Yes' : 'No'])], 'Follow ups'), XLSX, 'follow-ups.xlsx');
});
on('GET', '/api/report/tasks', ({ res, q }) => ((d) => json(res, 200, d))(tasksSummary(scopeRows(reportRows(orgOf(q)), reportScope(q)))));
// Workspace test numbers: calls to these count only on the "Internal test calls" line.
on('GET', '/api/report/test-numbers', ({ res, q }) => json(res, 200, { numbers: [...testNumbersOf(orgOf(q))] }));
on('PUT', '/api/report/test-numbers', ({ res, q, body }) => {
  const nums = testNumbersOf(orgOf(q));
  const list = [...new Set((Array.isArray(body?.numbers) ? body.numbers : []).map(normalisePhone).filter((p) => p.length === 10))];
  nums.clear(); list.forEach((p) => nums.add(p)); json(res, 200, { numbers: list });
});
on('GET', '/api/report/calls', ({ res, q }) => {
  const rows = filterRows(rowsInBox(scopeRows(reportRows(orgOf(q)), reportScope(q)), q.get('box') || 'uploaded'), logFilters(q));
  const skip = Number(q.get('skip') || 0); const limit = Number(q.get('limit') || 25);
  json(res, 200, { rows: rows.slice(skip, skip + limit), total: rows.length });
});
on('GET', '/api/report/export.xlsx', ({ res, q }) => {
  const sc = reportScope(q); const rows = filterRows(rowsInBox(scopeRows(reportRows(orgOf(q)), sc), q.get('box') || 'uploaded'), logFilters(q));
  // A campaign's export adds its sheet's columns and the agent's answers.
  const cols = sc.campaign ? campaignColumns(rows) : { inputs: [], answers: [] }; const extra = [...cols.inputs, ...cols.answers].map((c) => [c.key, c.label]);
  file(res, writeXlsx(exportTable(rows, 'Asia/Kolkata', extra), 'Calls'), XLSX, `calling-report-${new Date().toISOString().slice(0, 10)}.xlsx`);
});
on('GET', '/api/calls/log', ({ res, q }) => {
  const rows = scopedLog(q); const skip = Number(q.get('skip') || 0); const limit = Number(q.get('limit') || 50);
  json(res, 200, { rows: rows.slice(skip, skip + limit), total: rows.length, truncated: rows.length > 5000, row_cap: 5000 });
});
on('GET', '/api/campaigns/:id/metrics', ({ res, p, q }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  json(res, 200, { call_status: callStatus(logRows(orgOf(q)).filter((r) => r.campaign_id === c.campaign_id)) });
});
on('GET', '/api/calls/log/values', ({ res, q }) => {
  const col = q.get('column') || ''; const counts = new Map();
  for (const r of scopedLog(q, col)) { const v = r[col] == null ? '' : String(r[col]); counts.set(v, (counts.get(v) || 0) + 1); }
  const values = [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  json(res, 200, { values: values.slice(0, 500), truncated: values.length > 500 });
});
on('GET', '/api/calls', ({ res, q }) => {
  const list = filterCalls(q);
  json(res, 200, { calls: list.slice(0, Number(q.get('limit') || 50)).map(callRow), total: list.length, storage_connected: true });
});
on('GET', '/api/calls/report.xlsx', ({ res, q }) => {
  const rows = [['Call ID', 'Started', 'Contact', 'Phone', 'Agent', 'Campaign', 'Duration (s)', 'Turns', 'Summary'],
    ...filterCalls(q).map((c) => [c.call_id, c.started_at, c.contact_name, c.phone, c.agent, c.campaign_name, c.duration_seconds, c.num_turns, plainSummary(c)])];
  file(res, writeXlsx(rows, 'Calls'), XLSX, 'calls-report.xlsx');
});
on('GET', '/api/calls/:id', ({ res, p }) => {
  const c = callById(p.id); if (!c) return fail(res, 404, 'Call not found');
  // Analysis runs on its own the first time a call with talk is read (no button needed).
  if (!analyses[c.call_id] && c.num_turns && c.status === 'completed') analyses[c.call_id] = analyse(c);
  // Which campaign contact this call belongs to, so the page can show its rows, dials and neighbours.
  const camp = c.campaign_id ? campaignById(c.campaign_id) : null;
  const owner = camp?.contacts?.find((x) => x.call_id === c.call_id || (x.attempts_detail || []).some((t) => t.call_id === c.call_id)) || null;
  json(res, 200, { ...c, summary: plainSummary(c), no_answers: owner ? noAnswers(owner) : null, answers_source: owner?.answers_source || c.answers_source || null, analysis: analyses[c.call_id] || null, contact_ref: owner ? { campaign_id: camp.campaign_id, primary_id: owner.primary_id } : null });
});
on('GET', '/api/calls/:id/transcript.txt', ({ res, p }) => {
  const c = callById(p.id); if (!c) return fail(res, 404, 'Call not found');
  const t0 = Date.parse(c.started_at);
  const at = (ts) => { const x = Math.max(0, Math.round((Date.parse(ts) - t0) / 1000)); return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  const who = agentByKey(c.agent)?.label?.split(' ')[0] || 'Agent';
  const lines = [`Call ${c.call_id}`, `${c.contact_name || ''} ${c.phone || ''}`.trim(), `Started ${c.started_at}`, '',
    ...(c.events || []).filter((e) => e.kind.endsWith('_TURN')).map((e) => `[${at(e.ts)}] ${e.kind === 'AGENT_TURN' ? who : 'Caller'}: ${e.text}`)];
  file(res, Buffer.from(lines.join('\r\n'), 'utf8'), 'text/plain; charset=utf-8', `transcript-${c.call_id}.txt`);
}, { open: true });
on('POST', '/api/calls/:id/analyze', ({ res, p }) => {
  const c = callById(p.id); if (!c) return fail(res, 404, 'Call not found');
  setTimeout(() => json(res, 200, (analyses[c.call_id] = analyse(c))), 1200);
});
on('GET', '/api/live', ({ res }) => json(res, 200, { call: liveCall }));
on('POST', '/api/live/stop', ({ res }) => {
  if (!liveCall) return json(res, 200, { stopped: false, call_id: null });
  const a = agentByKey(liveCall.agent);
  const outputs = outputsOf(liveCall) || schemaOutputsFor(a, liveCall.context || {});
  if (!outputsOf(liveCall)) liveCall.events.push({ kind: 'TOOL_CALL', tool: 'submit_call_outputs', args: outputs, ts: nowIso() });
  Object.assign(liveCall, {
    status: 'completed',
    ended_at: nowIso(),
    duration_seconds: Math.max(1, Math.round((Date.now() - Date.parse(liveCall.started_at)) / 1000)),
    summary: summarise(outputs, liveCall.num_turns, liveCall.events.some((x) => x.kind === 'USER_TURN')),
    outputs,
    tools_called: ['submit_call_outputs'],
    total_tokens: Math.max(1, liveCall.num_turns) * 13000,
    telephony_provider: 'ozonetel',
    recording_source: 'ozonetel',
    recording_url: '',
    disconnect_reason: 'operator_hangup',
    contact_name: liveCall.contact_name || a?.label || '',
  });
  const callId = liveCall.call_id;
  calls.push(liveCall);
  liveCall = null;
  json(res, 200, { stopped: true, call_id: callId });
});

// Agents
on('GET', '/webrtc/agents', ({ res, q }) => json(res, 200, agents.filter(inOrg(q)).map(testerAgent)));
on('GET', '/api/agents', ({ res, q }) => json(res, 200, {
  agents: agents.filter(inOrg(q)).filter((a) => !!a.archived_at === !!q.get('archived')).map((a) => ({ key: a.key, archived_at: a.archived_at || null, label: a.label, description: a.description || '', models: agentModelTags(a), input_count: a.input_variables.length, output_count: a.output_variables.length, primary_id_key: a.primary_id_key, ozonetel_campaign: a.ozonetel_campaign || '', synced_platform: a.synced_platform, sync_status: a.sync_status, sync_last_error: a.sync_last_error, synced_at: a.synced_at || null, created_at: a.created_at, updated_at: a.updated_at, updated_by: a.updated_by })),
  storage_connected: true,
}));
on('GET', '/api/agents/meta', ({ res }) => json(res, 200, {
  providers: PROVIDERS,
  voices: Object.entries(VOICES).flatMap(([p, vs]) => vs.map(([name, gender]) => ({ name, provider: p, provider_label: PROVIDERS.find((x) => x.key === p).label, gender: gender ? gender[0].toUpperCase() + gender.slice(1) : gender }))),
  section_kinds: ['text', 'input', 'output'],
  output_types: ['string', 'number', 'boolean', 'enum', 'date', 'list'],
  input_types: ['string', 'phone', 'number', 'date', 'email'],
  input_transforms: ['', 'phonetic'],
  placeholders: PLACEHOLDERS, runtime_tokens: PLACEHOLDERS.map((x) => x.name),
  channels: [{ key: 'webrtc', label: 'Browser mic', configured: true }, { key: 'ozonetel', label: 'Ozonetel SIP', configured: true }],
  // Voice and brain. Presets fill the models; Custom lets a team pick each one.
  engines: ENGINES,
  // Redial rules shown under Settings > Advanced (live defaults).
  retry: { redial_enabled: true, defaults: { tries: DEFAULT_RETRY.tries, gap_minutes: DEFAULT_RETRY.gap_minutes }, limits: { tries: [1, 5], gap_minutes: [5, 1440] },
    statuses: Object.entries(OUTCOMES).filter(([, v]) => ['reached', 'not_reached', 'failed'].includes(v.group)).map(([key, v]) => ({ key, label: v.label, group: v.group, default_on: DEFAULT_RETRY.on.includes(key) })),
    presets: [{ key: 'unanswered', label: 'Only unanswered calls', on: ['no_answer', 'busy', 'unreachable', 'network_error', 'call_dropped'] }, { key: 'default', label: 'Unanswered and short calls', on: DEFAULT_RETRY.on }] },
  callbacks: { system_outputs: [] },
}));
// The live voice server's model list (Call console > Agent voice and model). Empty lists: the page falls back to the catalog above.
on('GET', '/webrtc/catalog', ({ res }) => json(res, 200, { stt: [], llm: [], tts: [], models: [] }));
on('GET', '/api/agents/schema', ({ res, q }) => json(res, 200, { agents: agents.filter(inOrg(q)).map(testerAgent) }));
on('POST', '/api/agents/refresh', ({ res }) => json(res, 200, { count: agents.length }));

const foreignLine = (name, org) => { const f = OZN_CAMPAIGNS.find((x) => x.name === name); return f && (f.org_id || 'org_moglix') !== org ? f : null; };
on('POST', '/api/agents', ({ res, body, q }) => {
  if (body.ozonetel_campaign && foreignLine(body.ozonetel_campaign, orgOf(q))) return fail(res, 403, 'That calling line belongs to another workspace. Pick one of this workspace\'s own lines.');
  const key = slug(body.label);
  if (!key) return fail(res, 400, 'Give the agent a name');
  if (agentByKey(key)) return fail(res, 409, `An agent called "${body.label}" already exists`);
  const from = body.copy_from ? agentByKey(body.copy_from) : null;
  const a = {
    key, label: body.label, org_id: orgOf(q), description: body.description || '', voice: from?.voice || '',
    ozonetel_campaign: body.ozonetel_campaign || '', ozonetel_type: body.ozonetel_type || '',
    primary_id_key: from?.primary_id_key || 'contact_phone', primary_id_label: from?.primary_id_label || 'contact_phone',
    providers: from?.providers || ['gemini'],
    input_variables: structuredClone(from?.input_variables || [{ key: 'contact_name', type: 'string', transform: '', sample: 'Test Supplier', share_on_call: true }, { key: 'contact_phone', type: 'phone', transform: '', sample: '9000000000', share_on_call: true }]),
    output_variables: structuredClone(from?.output_variables || []),
    sections: structuredClone(from?.sections || [{ id: 'sec_1', enabled: true, title: 'IDENTITY', kind: 'text', body: '' }, { id: 'sec_2', enabled: true, title: 'Call details', kind: 'input', body: '' }, { id: 'sec_3', enabled: true, title: 'Outcome reporting', kind: 'output', body: '' }]),
    synced_platform: null, sync_status: null, sync_last_error: null, synced_at: null, created_at: nowIso(), updated_at: nowIso(), updated_by: signedInEmail,
  };
  agentDefaults(a);
  if (from) for (const k of ['input_plan', 'retry', 'references', 'kb', 'pii_config', 'guardrails', 'lookups', 'engine', 'goals', 'goal_config', 'optional_tools', 'tool_policy', 'tool_functions', 'code_tools', 'webhook', 'mcps', 'whatsapp', 'post_call_integrations', 'data_enrichment', 'enrichment_ids', 'converters']) a[k] = structuredClone(from[k]);
  agents.unshift(a); json(res, 201, { agent: a });
});
on('GET', '/api/agents/:key', ({ res, p }) => { const a = agentByKey(p.key); a ? json(res, 200, { agent: a }) : fail(res, 404, 'Agent not found'); });
on('PUT', '/api/agents/:key', ({ res, p, body }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  if (body.ozonetel_campaign && foreignLine(body.ozonetel_campaign, a.org_id || 'org_moglix')) return fail(res, 403, 'That calling line belongs to another workspace. Pick one of this workspace\'s own lines.');
  for (const k of ['label', 'description', 'voice', 'ozonetel_campaign', 'ozonetel_type', 'primary_id_key', 'primary_id_label', 'input_plan', 'retry', 'references', 'kb', 'pii_config', 'guardrails', 'lookups', 'engine', 'goals', 'goal_config', 'optional_tools', 'tool_policy', 'tool_functions', 'code_tools', 'webhook', 'mcps', 'whatsapp', 'post_call_integrations', 'data_enrichment', 'enrichment_ids', 'converters']) if (k in body) a[k] = body[k];
  if ('sync_target' in body) {
    a.sync_target = body.sync_target || { type: 'none', url: '' };
    a.synced_platform = a.sync_target.type === 'none' ? null : a.sync_target.type;
    if (!a.synced_platform) Object.assign(a, { sync_status: null, sync_last_error: null });
  }
  touch(a);
  json(res, 200, { agent: a });
});
on('DELETE', '/api/agents/:key', ({ res, p }) => {
  const i = agents.findIndex((a) => a.key === p.key); if (i < 0) return fail(res, 404, 'Agent not found');
  const used = campaigns.filter((c) => c.agent === p.key).length;
  const gone = agents[i]; gone.archived_at = nowIso(); // archived, not removed: prompt and fields can be restored
  // A synced agent tells Clarix it is gone, so Clarix archives its setup instead of showing a dead agent.
  if (gone.synced_platform === 'clarix') fetch(`${CLARIX_URL}/public/webhooks/exchange/agents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: gone.key, name: gone.label, deleted: true }) }).catch(() => {});
  json(res, 200, used ? { note: `${used} campaign(s) still reference this agent; their history is kept.` } : {});
});
on('POST', '/api/agents/:key/restore', ({ res, p }) => { const a = agents.find((k) => k.key === p.key); if (!a) return fail(res, 404, 'Agent not found'); delete a.archived_at; json(res, 200, { key: a.key }); });
on('PUT', '/api/agents/:key/sections', ({ res, p, body }) => { const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found'); a.sections = body.sections || []; touch(a); json(res, 200, { agent: a }); });
on('PUT', '/api/agents/:key/inputs', ({ res, p, body }) => { const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found'); a.input_variables = body.variables || []; touch(a); json(res, 200, { agent: a }); });
on('PUT', '/api/agents/:key/outputs', ({ res, p, body }) => { const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found'); a.output_variables = body.variables || []; touch(a); json(res, 200, { agent: a }); });
on('GET', '/api/agents/:key/generated', ({ res, p }) => { const a = agentByKey(p.key); a ? json(res, 200, generated(a)) : fail(res, 404, 'Agent not found'); });
on('POST', '/api/agents/:key/preview', ({ res, p, body }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  json(res, 200, { prompt: promptFrom(a, body?.sections || a.sections), draft: Boolean(body?.sections) });
});
on('POST', '/api/agents/:key/sync', ({ res, p, body }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  // Target behaviour: sync can be repeated at any time; it pushes the current agent.
  a.synced_platform = body.platform_key || a.synced_platform || 'clarix';
  pushAgent(a);
  json(res, 200, { agent: a });
});
on('POST', '/api/agents/:key/whatsapp/test', ({ res, p, body }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  const to = String(body?.to || '+91 98200 11223').trim();
  const tpl = String(body?.template_name || 'pi_dispatch_confirmation_v2');
  const sid = body?.sid || a.whatsapp?.sid || 'HXIN1748290184IN';
  json(res, 200, {
    ok: true,
    provider: 'Kaleyra WhatsApp Business API',
    endpoint: `https://api.kaleyra.io/v1/${sid}/messages`,
    message_id: `msg_klr_${randomUUID().slice(0, 8)}`,
    status: '202 Accepted · Delivered to WhatsApp handoff',
    to,
    template_name: tpl,
    sent_at: nowIso(),
  });
});
// Try a file against draft Input file settings: what it would become (PRD-ECHO-19 section 4.1).
on('POST', '/api/agents/:key/check-file', ({ res, p, req, raw: buf }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  const form = multipart(req, buf);
  if (!form.file?.content) return fail(res, 400, 'No file received');
  let rows; try { rows = readTable(form.file.filename || 'f.xlsx', form.file.content); } catch { return fail(res, 400, 'Could not read that spreadsheet'); }
  const [headers, ...data] = rows;
  const draft = { ...a, input_plan: form.plan ? JSON.parse(form.plan) : a.input_plan };
  const prop = proposeMapping(draft, headers);
  const fileRows = data.map((r, i) => fileRow(draft, Object.fromEntries(prop.filter((m) => m.index !== null).map((m) => [m.column, String(r[m.index] ?? '').trim()])), i + 1));
  const groups = groupRows(draft, fileRows);
  const missing = prop.filter((m) => m.index === null && !m.optional).map((m) => m.column);
  // Columns whose value never changes inside a group: good "whole call" candidates.
  const keys = draft.input_variables.map((v) => v.key);
  const steady = keys.filter((k) => groups.every((g) => new Set(g.rows.map((r) => r.ctx[k])).size <= 1));
  json(res, 200, { rows: fileRows.length, calls: groups.length, biggest: Math.max(0, ...groups.map((g) => g.rows.length)), split: groups.filter((g) => g.parts > 1 && g.part === 1).length,
    bad: fileRows.filter((r) => r.bad).length, missing_columns: missing, missing_required: prop.filter((m) => m.index === null && m.required).map((m) => m.column), steady_columns: steady,
    headers, mapping: prop.map((m) => ({ column: m.column, index: m.index, header: m.header, matched_by: m.matched_by, required: m.required })), answer_credits: groups.reduce((n, g) => n + g.rows.length, 0) * credits.price('answered_line'),
    sample: groups.slice(0, 4).map((g) => ({ key: g.key, rows: g.rows.length, first: g.rows.slice(0, 3).map((r) => r.row) })) });
});

function inferColType(key, vals, kind = 'input') {
  const clean = vals.map((x) => String(x ?? '').trim()).filter(Boolean);
  const all = (re) => clean.length > 0 && clean.every((x) => re.test(x));
  const isCodeOrDoc = /po_|^po$|order|invoice|code|pin|zip|hsn|gst|batch|_id$|^id$|_no$|number/.test(key);
  if (/phone|mobile|contact_no|whatsapp|cell|tel/.test(key) || (!isCodeOrDoc && all(/^\+?[\d\s()-]{10,15}$/))) return { type: 'phone', options: [] };
  if (/email|mail/.test(key) || all(/^[^@\s]+@[^@\s.]+\.[^@\s]+$/)) return { type: 'email', options: [] };
  if (/date|due|eta|_on$|deadline|schedule/.test(key) || all(/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$|^\d{4}-\d{2}-\d{2}/)) return { type: 'date', options: [] };
  const uniq = [...new Set(clean)];
  const boolSet = new Set(['yes', 'no', 'true', 'false', 'y', 'n', '0', '1']);
  if (kind === 'output' && uniq.length >= 1 && uniq.every((x) => boolSet.has(x.toLowerCase()))) return { type: 'boolean', options: [] };
  if (all(/^-?[\d,]+(\.\d+)?$/) && !/code|_no$|number|id$|pin|phone|mobile/.test(key)) return { type: 'number', options: [] };
  if (kind === 'output' && uniq.length >= 2 && uniq.length <= 8 && clean.length >= uniq.length && uniq.every((x) => x.length <= 36)) return { type: 'enum', options: uniq };
  return { type: 'string', options: [] };
}
function guessFieldType(key, sample = '') {
  const k = String(key || '').toLowerCase();
  if (/phone|mobile|whatsapp|cell|tel/.test(k) || /^\+?[\d\s-]{8,15}$/.test(String(sample))) return 'phone';
  if (/email/.test(k) || /^[^@\s]+@[^@\s]+$/.test(String(sample))) return 'email';
  if (/date|eta|due/.test(k)) return 'date';
  if (/qty|count|amount|price|rate|num/.test(k)) return 'number';
  return 'string';
}

on('POST', '/api/agents/:key/infer-sheet', ({ req, res, p, raw: buf }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  const form = multipart(req, buf);
  if (!form.file?.content) return fail(res, 400, 'Upload an .xlsx, .xls or .csv file');
  const kind = form.kind === 'output' ? 'output' : 'input';
  let rows;
  try { rows = readTable(form.file.filename, form.file.content); }
  catch { return fail(res, 400, 'Could not read that spreadsheet. Upload a valid .xlsx or .csv file.'); }
  const [head = [], ...data] = rows;
  if (!head.length) return fail(res, 400, 'Could not find header columns in the first row');
  const seen = {};
  const cols = [];
  head.forEach((rawHeader, idx) => {
    const h = String(rawHeader ?? '').trim();
    if (!h) return;
    let key = h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || `col_${idx + 1}`;
    seen[key] = (seen[key] || 0) + 1;
    if (seen[key] > 1) key = `${key}_${seen[key]}`;
    const vals = data.slice(0, 100).map((r) => r[idx]);
    const sample = String(vals.find((x) => String(x ?? '').trim() !== '') ?? '').trim();
    const { type, options } = inferColType(key, vals, kind);
    const isId = /order|po_|^po$|invoice|_no$|number|code|^id$|_id$|line|lr|awb|docket|batch|plant/.test(key);
    const phonetic = kind === 'input' && type === 'string' && isId && vals.some((x) => /\d{4,}/.test(String(x || '')));
    cols.push({
      key,
      header: h,
      label: h,
      type,
      options,
      sample,
      transform: phonetic ? 'phonetic' : '',
      share_on_call: true,
      allow_empty: kind === 'input' ? !(type === 'phone' || /supplier_code|vendor_code|plant_id|^id$|phone|mobile/.test(key)) : false,
      required: kind === 'output' ? true : (type === 'phone' || /supplier_code|vendor_code|plant_id|^id$|phone|mobile/.test(key)),
    });
  });
  json(res, 200, { file: form.file.filename, kind, row_count: data.length, columns: cols });
});

on('GET', '/api/enrichments', ({ res, q }) => {
  json(res, 200, { enrichments: enrichmentsForOrg(orgOf(q)) });
});
on('POST', '/api/enrichments', ({ res, q, body }) => {
  const org = orgOf(q);
  const name = String(body?.name || '').trim();
  const lookupKey = String(body?.lookup_key || '').trim();
  const webhookUrl = String(body?.webhook_url || '').trim();
  if (!name) return fail(res, 400, 'Enrichment name is required');
  if (!lookupKey) return fail(res, 400, 'Lookup ID column is required');
  if (webhookUrl && !/^https?:\/\/\S+/i.test(webhookUrl)) return fail(res, 400, 'Enter a valid http:// or https:// webhook URL');
  const item = {
    id: `enr_${randomUUID().slice(0, 8)}`,
    org_id: org,
    builtin: false,
    name,
    description: String(body?.description || '').trim(),
    enabled: true,
    mode: body?.mode === 'fanout' ? 'fanout' : 'single',
    lookup_key: lookupKey,
    webhook_url: webhookUrl || 'https://erp.example.com/api/echo/enrich',
    method: body?.method === 'GET' ? 'GET' : 'POST',
    auth_header: String(body?.auth_header || ''),
    common_fields: Array.isArray(body?.common_fields) ? body.common_fields.map((s) => String(s || '').trim()).filter(Boolean) : [],
    fanout_field: String(body?.fanout_field || 'spocs').trim() || 'spocs',
    fanout_fields: Array.isArray(body?.fanout_fields) ? body.fanout_fields.map((s) => String(s || '').trim()).filter(Boolean) : [],
    sample_lookup_value: String(body?.sample_lookup_value || '').trim(),
    setup_mode: body?.setup_mode === 'script' ? 'script' : 'visual',
    script_format: body?.script_format === 'yaml' || body?.script_format === 'json' ? body.script_format : 'python',
    script_code: String(body?.script_code || ''),
    script_filename: String(body?.script_filename || ''),
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  enrichmentsForOrg(org).push(item);
  json(res, 201, { enrichment: item });
});
on('PUT', '/api/enrichments/:id', ({ res, p, q, body }) => {
  const org = orgOf(q);
  const list = enrichmentsForOrg(org);
  const item = list.find((e) => e.id === p.id);
  if (!item) return fail(res, 404, 'Enrichment not found');
  if (body?.webhook_url && !/^https?:\/\/\S+/i.test(String(body.webhook_url).trim())) {
    return fail(res, 400, 'Enter a valid http:// or https:// webhook URL');
  }
  for (const k of ['name', 'description', 'mode', 'lookup_key', 'webhook_url', 'method', 'auth_header', 'common_fields', 'fanout_field', 'fanout_fields', 'sample_lookup_value', 'setup_mode', 'script_format', 'script_code', 'script_filename']) {
    if (k in (body || {})) item[k] = body[k];
  }
  item.updated_at = nowIso();
  // Sync attached agents' primary data_enrichment snapshot when this enrichment is first in enrichment_ids.
  for (const ag of agents) {
    if ((ag.org_id || 'org_moglix') !== org) continue;
    if (Array.isArray(ag.enrichment_ids) && ag.enrichment_ids[0] === item.id) {
      ag.data_enrichment = { ...ag.data_enrichment, enabled: ag.data_enrichment?.enabled !== false, ...structuredClone(item) };
    }
  }
  json(res, 200, { enrichment: item });
});
on('DELETE', '/api/enrichments/:id', ({ res, p, q }) => {
  const org = orgOf(q);
  const list = enrichmentsForOrg(org);
  const idx = list.findIndex((e) => e.id === p.id);
  if (idx < 0) return fail(res, 404, 'Enrichment not found');
  if (list[idx].builtin) return fail(res, 400, 'Built-in enrichments cannot be deleted; detach it from the agent instead.');
  const [removed] = list.splice(idx, 1);
  for (const ag of agents) {
    if ((ag.org_id || 'org_moglix') !== org) continue;
    if (Array.isArray(ag.enrichment_ids)) {
      ag.enrichment_ids = ag.enrichment_ids.filter((id) => id !== removed.id);
    }
  }
  json(res, 200, { deleted: true, id: removed.id });
});

on('POST', '/api/agents/:key/enrichment/test', ({ res, p, body }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  const cfg = body || {};
  const mode = cfg.mode === 'fanout' ? 'fanout' : 'single';
  const lookupKey = String(cfg.lookup_key || (mode === 'fanout' ? 'plant_id' : 'supplier_id')).trim();
  const lookupVal = String(cfg.sample_lookup_value || (mode === 'fanout' ? 'PLT-GUJ-04' : 'SUP-10482')).trim();
  const commonFields = (Array.isArray(cfg.common_fields) && cfg.common_fields.length)
    ? cfg.common_fields
    : (mode === 'fanout' ? ['kam_name', 'plant_name'] : ['phone_number', 'supplier_name', 'email']);

  if (mode === 'fanout') {
    const spocKeys = (Array.isArray(cfg.fanout_fields) && cfg.fanout_fields.length)
      ? cfg.fanout_fields
      : ['spoc_name', 'spoc_phone', 'spoc_email'];
    const commonData = {};
    commonFields.forEach((f) => {
      if (/kam/.test(f)) commonData[f] = 'Rohan Deshmukh';
      else if (/plant_name|plant/.test(f)) commonData[f] = 'Panoli Formulation Plant IV';
      else if (/city|location/.test(f)) commonData[f] = 'Bharuch, Gujarat';
      else if (/email/.test(f)) commonData[f] = 'kam.panoli@enterprise.example';
      else commonData[f] = `Sample ${f}`;
    });
    const spocTemplates = [
      ['Rajesh Patel', '9825011201', 'rajesh.patel@plant-guj04.example', 'Dispatch Lead'],
      ['Meena Shah', '9825011202', 'meena.shah@plant-guj04.example', 'Production Planner'],
      ['Vikram Joshi', '9825011203', 'vikram.joshi@plant-guj04.example', 'QA Head'],
      ['Anita Desai', '9825011204', 'anita.desai@plant-guj04.example', 'Plant Commercial'],
    ];
    const spocItems = spocTemplates.map(([nm, ph, em, role]) => {
      const obj = {};
      spocKeys.forEach((f) => {
        if (/phone|mobile|tel/.test(f)) obj[f] = ph;
        else if (/email/.test(f)) obj[f] = em;
        else if (/role|title|dept/.test(f)) obj[f] = role;
        else if (/name/.test(f)) obj[f] = nm;
        else obj[f] = `${nm} (${f})`;
      });
      return obj;
    });
    const fanKey = String(cfg.fanout_field || 'spocs').trim();
    const responseJson = { [lookupKey]: lookupVal, ...commonData, [fanKey]: spocItems };
    const spawnedCalls = spocItems.map((sp, i) => ({
      call_seq: i + 1,
      group_key: lookupVal,
      [lookupKey]: lookupVal,
      ...commonData,
      ...sp,
    }));
    const fieldsToAdd = [...commonFields, ...spocKeys].map((key) => ({
      key,
      type: guessFieldType(key, spawnedCalls[0]?.[key] || ''),
      sample: String(spawnedCalls[0]?.[key] ?? ''),
      share_on_call: true,
      allow_empty: false,
    }));
    return json(res, 200, {
      ok: true,
      status_code: 200,
      latency_ms: 142,
      mode: 'fanout',
      webhook_url: cfg.webhook_url || 'https://erp.example.com/api/echo/enrich-plant',
      summary: `1 uploaded row (${lookupVal}) -> fetched ${commonFields.length} common field(s) + ${spocItems.length} SPOCs -> spawns ${spawnedCalls.length} outbound calls sharing ${lookupKey} output.`,
      response_json: responseJson,
      spawned_calls: spawnedCalls,
      fields_to_add: fieldsToAdd,
    });
  }

  const singleData = {};
  commonFields.forEach((f) => {
    if (/phone|mobile|tel/.test(f)) singleData[f] = '9820411890';
    else if (/email/.test(f)) singleData[f] = 'dispatch@bharuchpack.example';
    else if (/supplier_name|vendor_name|name/.test(f)) singleData[f] = 'Bharuch Packagers Pvt Ltd';
    else if (/kam/.test(f)) singleData[f] = 'Priya Nair';
    else singleData[f] = `Enriched ${f}`;
  });
  const fieldsToAdd = commonFields.map((key) => ({
    key,
    type: guessFieldType(key, singleData[key] || ''),
    sample: String(singleData[key] ?? ''),
    share_on_call: true,
    allow_empty: false,
  }));
  json(res, 200, {
    ok: true,
    status_code: 200,
    latency_ms: 96,
    mode: 'single',
    webhook_url: cfg.webhook_url || 'https://erp.example.com/api/echo/enrich-supplier',
    summary: `1 uploaded row (${lookupVal}) -> enriched ${commonFields.length} field(s) -> 1 outbound call.`,
    response_json: { [lookupKey]: lookupVal, ...singleData },
    spawned_calls: [{ call_seq: 1, [lookupKey]: lookupVal, ...singleData }],
    fields_to_add: fieldsToAdd,
  });
});

on('POST', '/api/agents/:key/converter/test', ({ res, p, body }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  const side = body?.side === 'output' ? 'output' : 'input';
  const cfg = body || {};
  const check = validateConverterConfig(side, cfg);
  if (!check.ok) return fail(res, 400, check.error);
  if (side === 'input') {
    const out = runInputConverter(a, null, cfg, { enrichments: agentEnrichments(a) });
    return json(res, 200, out);
  }
  const out = runOutputConverter(a, null, [], null, cfg);
  json(res, 200, out);
});

const KB_LIMITS = { file: ['files', 25, 'Files & connected sources'], text: ['texts', 50, 'Text snippets'], url: ['urls', 200, 'URLs'] };
function bumpKbUsage(a, kind) {
  agentDefaults(a);
  const [field, max, label] = KB_LIMITS[kind] || KB_LIMITS.file;
  const cur = Number(a.kb.usage_30d?.[field] || 0);
  if (cur >= max) return `${label} limit (${max} per 30 days) reached`;
  a.kb.usage_30d[field] = cur + 1;
  a.kb.status = 'ready';
  return '';
}
on('POST', '/api/agents/:key/references', ({ res, p, req, body, raw: buf }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  agentDefaults(a);
  const ctype = req.headers['content-type'] || '';
  if (ctype.includes('application/json')) {
    const kind = body?.kind === 'url' ? 'url' : 'text';
    const scope = body?.scope === 'agent' ? 'agent' : 'campaign';
    if (kind === 'text') {
      const name = String(body?.name || '').trim().slice(0, 120);
      const content = String(body?.content || '').trim();
      if (!name || !content) return fail(res, 400, 'Snippet title and text content are required');
      const err = bumpKbUsage(a, 'text'); if (err) return fail(res, 429, err);
      const ref = { id: randomUUID().slice(0, 8), kind: 'text', name, content, chars: content.length, scope, status: 'ready', added_at: nowIso(), updated_at: nowIso() };
      a.references.push(ref); touch(a);
      return json(res, 201, { reference: ref, agent: a });
    }
    const urlStr = String(body?.url || '').trim();
    if (!/^https?:\/\/\S+/i.test(urlStr)) return fail(res, 400, 'Enter a valid http:// or https:// URL');
    const err = bumpKbUsage(a, 'url'); if (err) return fail(res, 429, err);
    const name = String(body?.name || urlStr).trim().slice(0, 140);
    const ref = { id: randomUUID().slice(0, 8), kind: 'url', name, url: urlStr, auto_refresh: !!body?.auto_refresh, scope, status: 'ready', added_at: nowIso(), updated_at: nowIso() };
    a.references.push(ref); touch(a);
    return json(res, 201, { reference: ref, agent: a });
  }
  const form = multipart(req, buf);
  if (!form.file?.content) return fail(res, 400, 'No file received');
  if (form.file.content.length > 50 * 1024 * 1024) return fail(res, 413, 'Reference files can be up to 50 MB');
  const err = bumpKbUsage(a, 'file'); if (err) return fail(res, 429, err);
  const scope = form.scope === 'agent' ? 'agent' : 'campaign';
  const ref = { id: randomUUID().slice(0, 8), kind: 'file', name: form.file.filename, size_kb: Math.round(form.file.content.length / 1024), scope, status: 'ready', added_at: nowIso(), updated_at: nowIso(),
    // Campaign scope: deleted 7 days after the campaign that uses it ends. Agent scope: kept until removed.
    keep: scope === 'campaign' ? 'Deleted 7 days after each campaign ends' : 'Kept until removed' };
  a.references.push(ref); touch(a);
  json(res, 201, { reference: ref, agent: a });
});
on('PUT', '/api/agents/:key/references/:id', ({ res, p, body }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  agentDefaults(a);
  const ref = (a.references || []).find((r) => r.id === p.id);
  if (!ref) return fail(res, 404, 'Knowledge source not found');
  const kind = ref.kind === 'url' ? 'url' : ref.kind === 'text' ? 'text' : 'file';
  if (kind === 'text') {
    const nextName = 'name' in (body || {}) ? String(body.name || '').trim().slice(0, 120) : ref.name;
    const nextContent = 'content' in (body || {}) ? String(body.content || '').trim() : ref.content;
    if (!nextName || !nextContent) return fail(res, 400, 'Snippet title and text content are required');
    ref.name = nextName; ref.content = nextContent; ref.chars = nextContent.length;
  } else if (kind === 'url') {
    if ('url' in (body || {})) {
      const urlStr = String(body.url || '').trim();
      if (!/^https?:\/\/\S+/i.test(urlStr)) return fail(res, 400, 'Enter a valid http:// or https:// URL');
      ref.url = urlStr;
    }
    if ('name' in (body || {}) && String(body.name || '').trim()) ref.name = String(body.name).trim().slice(0, 140);
    if ('auto_refresh' in (body || {})) ref.auto_refresh = !!body.auto_refresh;
  } else if ('name' in (body || {}) && String(body.name || '').trim()) {
    ref.name = String(body.name).trim().slice(0, 140);
  }
  const err = bumpKbUsage(a, kind); if (err) return fail(res, 429, err);
  ref.status = 'ready'; ref.updated_at = nowIso(); touch(a);
  json(res, 200, { reference: ref, agent: a });
});
on('DELETE', '/api/agents/:key/references/:id', ({ res, p }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  a.references = a.references.filter((r) => r.id !== p.id); touch(a); json(res, 200, { agent: a });
});
on('GET', '/api/agents/:key/template.xlsx', ({ res, p }) => {
  const a = agentByKey(p.key); if (!a) return fail(res, 404, 'Agent not found');
  file(res, writeXlsx(templateRows(a), 'Contacts'), XLSX, `${a.key}_template.xlsx`);
});

// Campaigns
on('GET', '/api/campaigns', ({ res, q }) => json(res, 200, {
  campaigns: campaigns.filter(inOrg(q)).filter((c) => !!c.archived_at === !!q.get('archived')).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).map(campaignSummary), storage_connected: true,
}));
on('POST', '/api/campaigns', ({ res, body, q }) => {
  const a = agentByKey(body.agent); if (!a) return fail(res, 400, 'Pick an agent');
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const c = {
    campaign_id: `${slug(a.label).replace(/_/g, '-')}-${randomUUID().slice(0, 8)}`, name: uniqueName(`${a.label} - ${stamp}`),
    agent: a.key, org_id: orgOf(q), provider: body.provider || a.providers[0], source: 'internal', direction: body.direction || 'outbound',
    description: body.description || '', created_at: nowIso(), contacts: [], clarix_batch_id: null,
  };
  claimCampaign(c.campaign_id); campaigns.push(c); json(res, 201, { campaign_id: c.campaign_id });
});
/** Campaign names are unique: a second campaign in the same minute gets (2), (3)... */
function uniqueName(base) {
  const taken = new Set(campaigns.map((x) => x.name));
  if (!taken.has(base)) return base;
  let n = 2; while (taken.has(`${base} (${n})`)) n++;
  return `${base} (${n})`;
}
on('GET', '/api/campaigns/:id', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  const a = agentByKey(c.agent);
  json(res, 200, { ...campaignSummary(c), direction: c.direction, schema: {
    label: a?.label || c.agent, output_variables: a?.output_variables || [], primary_id_label: a?.primary_id_label || 'Primary id',
    ozonetel_campaign: a?.ozonetel_campaign || '', input_columns: a?.input_variables.map((v) => v.key) || [],
  } });
});
// Archive, never delete: the campaign leaves the list, keeps its calls and results, and can be restored.
on('DELETE', '/api/campaigns/:id', ({ res, p }) => { const c = campaignById(p.id); if (c) c.archived_at = nowIso(); json(res, 200, { archived: !!c }); });
on('POST', '/api/campaigns/:id/restore', ({ res, p }) => { const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found'); delete c.archived_at; json(res, 200, campaignSummary(c)); });
on('GET', '/api/campaigns/:id/contacts', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  json(res, 200, { contacts: c.contacts.map((x) => ({ primary_id: x.primary_id, phone: x.phone, name: x.name, rows_answered: x.items?.length ? rowStates(c, x).filter((r) => r.state === 'answered').length : null, no_answers: noAnswers(x), answers_source: x.answers_source || null, status: x.status, outcome: contactOutcome(x), outcome_group: OUTCOMES[contactOutcome(x)]?.group, rows_count: x.items?.length || 1, last_provider: (() => { const l = (x.attempts_detail || []).slice(-1)[0]; return l ? { name: l.provider_name || 'ozonetel', Status: l.provider.Status, CustomerStatus: l.provider.CustomerStatus, DialStatus: l.provider.DialStatus, HangupBy: l.provider.HangupBy } : null; })(), part: x.part || 1, parts: x.parts || 1, call_id: x.call_id || null, call_result: x.call_result || null, reason: x.reason || null, next_attempt_at: x.next_attempt_at || null, validation_error: x.validation_error || null, recording_call_id: x.recording_call_id || null, last_attempt_status: x.last_attempt_status || null, last_attempt_reason: x.last_attempt_reason || null, ...rowTiming(x.attempts_detail || []), attempts: (x.attempts_detail || []).length || x.attempts || 0, anomalies: [...new Set((x.attempts_detail || []).flatMap((a) => a.mapped.anomalies))] })) });
});
on('GET', '/api/campaigns/:id/rows', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  const a = agentByKey(c.agent); const rows = campaignRows(c);
  json(res, 200, { rows, counts: rows.reduce((m, r) => { m[r.state] = (m[r.state] || 0) + 1; return m; }, {}), states: ROW_STATES, grouped: planOf(a).mode === 'group',
    row_columns: rowColumns(a), answer_fields: answerFields(a).filter((k) => k !== 'row'), contacts: c.contacts.length });
});
on('GET', '/api/campaigns/:id/responses', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  json(res, 200, { responses: c.contacts.filter((x) => HAS_CALL.has(x.status) || (MODE === 'live' && x.status === 'dialled')).map((x) => ({ primary_id: x.primary_id, name: x.name, phone: x.phone, no_answers: noAnswers(x), answers_source: x.answers_source || null, status: hasOutputs(x) ? 'captured' : x.status, outcome: contactOutcome(x), call_result: x.call_result || null, talk_seconds: rowTiming(x.attempts_detail || []).talk_seconds, captured_at: x.captured_at || null, call_id: x.call_id || null, outputs: x.outputs || {} })) });
});
on('GET', '/api/campaigns/:id/contacts/:pid', ({ res, p }) => {
  const c = campaignById(p.id); const x = c?.contacts.find((r) => r.primary_id === p.pid);
  if (!x) return fail(res, 404, 'Contact not found');
  const call = x.call_id ? callById(x.call_id) : null;
  const transcript = (call?.events || []).filter((e) => e.kind !== 'CALL_CONTEXT').map((e) =>
    e.kind === 'TOOL_CALL' ? { role: 'tool', text: '', ts: e.ts, tool: e.tool, args: e.args } : { role: e.kind === 'USER_TURN' ? 'user' : 'agent', text: e.text || '', ts: e.ts });
  const ag = agentByKey(c.agent);
  const order = c.contacts.map((r) => r.primary_id);
  const at = order.indexOf(x.primary_id);
  json(res, 200, {
    campaign: { campaign_id: c.campaign_id, name: c.name, agent: c.agent, agent_label: ag?.label || c.agent },
    prev: at > 0 ? order[at - 1] : null, next: at < order.length - 1 ? order[at + 1] : null, position: at + 1, total: order.length,
    outcome: contactOutcome(x), outcome_group: OUTCOMES[contactOutcome(x)]?.group, no_answers: noAnswers(x), answers_source: x.answers_source || null, context: x.context || {},
    rows: x.items?.length ? rowStates(c, x).map((r) => ({ n: r.n, row: r.row, values: r.values, answer: r.answer, state: r.state, state_label: ROW_STATES[r.state], saved_second: r.saved_second, say: r.say, last: r.last })) : null,
    row_columns: x.items?.length ? rowColumns(ag) : [], answer_fields: answerFields(ag), part: x.part || 1, parts: x.parts || 1, call_id: x.call_id || null,
    contact: { name: x.name, phone: x.phone }, status: x.status, call_result: x.call_result || null, reason: x.reason || null, attempts: (x.attempts_detail || []).length || x.attempts || 0,
    next_attempt_at: x.next_attempt_at || null, last_attempt_status: x.last_attempt_status || null, last_attempt_reason: x.last_attempt_reason || null,
    timing: rowTiming(x.attempts_detail || []), attempt_log: (x.attempts_detail || []).map((a) => ({ attempt: a.attempt, started_at: a.started_at, ended_at: a.ended_at, ring_seconds: a.ring_seconds, talk_seconds: a.stream?.connected ? a.talk_seconds : 0, status: a.mapped.status, result: a.mapped.result, reason: a.mapped.reason, outcome: a.outcome, facts: a.facts, anomalies: a.mapped.anomalies, stream: a.stream, provider_name: a.provider_name || 'ozonetel', provider: a.provider, call_id: a.call_id || null })),
    response: { validation_error: x.validation_error || null },
    call: call ? { duration_seconds: call.duration_seconds, num_turns: call.num_turns, matched_by: 'campaign' } : null,
    audio: { available: Boolean(call), call_id: call?.call_id || null },
    outputs: x.outputs || {}, transcript,
  });
});
on('POST', '/api/campaigns/:id/upload', ({ res, p, q, req, raw: buf }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  const a = agentByKey(c.agent); if (!a?.ozonetel_campaign) return fail(res, 400, 'This agent is not mapped to an Ozonetel campaign');
  if (c.contacts.length) return fail(res, 409, 'This campaign already has its contact list');
  const form = multipart(req, buf);
  if (!form.file?.content) return fail(res, 400, 'No file received');
  let rows;
  try { rows = readTable(form.file.filename || 'f.xlsx', form.file.content); } catch { return fail(res, 400, 'Could not read that spreadsheet'); }
  if (!rows.length) return fail(res, 400, 'The sheet is empty');
  if (q.get('dry_run') !== 'true' && credits.view(c.org_id || 'org_moglix').balance <= 0) return fail(res, 402, 'The workspace is out of credits. Buy credits to start calling.');
  const [headers, ...data] = rows;
  const proposal = proposeMapping(a, headers);
  if (q.get('dry_run') === 'true') {
    // What the file becomes: rows grouped into calls by the agent's Input file settings.
    const rows = data.map((r, i) => {
      const ctx = Object.fromEntries(proposal.filter((m) => m.index !== null).map((m) => [m.column, String(r[m.index] ?? '').trim()]));
      return { ...fileRow(a, ctx, i + 1), skipped_reason: skipReasonForRow(a, ctx) };
    });
    const active = rows.filter((x) => !x.skipped_reason);
    const groups = groupRows(a, active);
    return json(res, 200, { mapping: proposal, sheet_headers: headers, sample_rows: data.slice(0, 5), parsed_rows: data.length,
      skipped: rows.length - active.length,
      grouping: { mode: planOf(a).mode, group_by: planOf(a).group_by, calls: groups.length, biggest: Math.max(0, ...groups.map((g) => g.rows.length)), split: groups.filter((g) => g.parts > 1 && g.part === 1).length } });
  }
  const map = form.mapping ? JSON.parse(form.mapping) : Object.fromEntries(proposal.map((m) => [m.column, m.index]));
  const parsed = data.map((r, i) => {
    const ctx = Object.fromEntries(Object.entries(map).filter(([, idx]) => idx !== null && idx !== undefined).map(([k, idx]) => [k, String(r[idx] ?? '').trim()]));
    return { ...fileRow(a, ctx, i + 1), skipped_reason: skipReasonForRow(a, ctx) };
  });
  const active = parsed.filter((x) => !x.skipped_reason);
  c.skipped_rows = parsed.filter((x) => !!x.skipped_reason).map((x) => ({
    row: x.row, contact: x.ctx.supplier_name || x.ctx.contact_name || x.ctx.supplier_id || '', reason: x.skipped_reason, values: x.ctx,
  }));
  c.file_rows = parsed.length;
  c.contacts = markRepeats(a, groupRows(a, active).map((g) => contactFrom(a, g)));
  const dialled = dialCampaign(c);
  json(res, 200, { stored: c.contacts.length, dial: { dialled, ozonetel_campaign: a.ozonetel_campaign } });
});
on('POST', '/api/campaigns/:id/dial', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  if (credits.view(c.org_id || 'org_moglix').balance <= 0) return fail(res, 402, 'The workspace is out of credits. Buy credits to start calling.');
  json(res, 200, { dialled: dialCampaign(c), ozonetel_campaign: agentByKey(c.agent)?.ozonetel_campaign || '' });
});
// Pause holds every call not yet placed; resume places them again (and any retry that came due while paused).
on('POST', '/api/campaigns/:id/pause', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  if (campaignStatus(c) !== 'running') return fail(res, 409, 'Only a running campaign can be paused');
  c.paused = true; c.contacts.forEach((r) => notifyClarix(c, r));
  json(res, 200, { status: campaignStatus(c) });
});
on('POST', '/api/campaigns/:id/resume', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  if (!c.paused) return fail(res, 409, 'This campaign is not paused');
  if (credits.view(c.org_id || 'org_moglix').balance <= 0) return fail(res, 402, 'The workspace is out of credits. Buy credits to resume calling.');
  c.paused = false;
  const waiting = c.contacts.filter((r) => ['pending', 'queued', 'dialled', 'scheduled'].includes(r.status) || (r.status === 'retry_scheduled' && Date.parse(r.next_attempt_at || 0) <= Date.now()));
  waiting.forEach((r, i) => setTimeout(() => placeCampaignCall(c, r), (800 + i * 400) * WAIT_SCALE));
  json(res, 200, { status: campaignStatus(c), resumed: waiting.length });
});
// Target backend: Stop ends a campaign. Rows not yet dialled become Cancelled (not dialled).
on('POST', '/api/campaigns/:id/stop', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  c.stopped = true;
  let n = 0;
  for (const r of c.contacts) if (OPEN.has(r.status) && r.status !== 'calling' && r.status !== 'in_progress') { settleRow(c, r, 'cancelled', { reason: 'not_dialled_stopped' }); n++; }
  json(res, 200, { stopped: n, status: campaignStatus(c) });
});
// Your file with answers: every uploaded row once, in file order, with its call's outcome and its own answers.
const PLATFORM_COLS = new Set(['call_status', 'dials', 'talk_seconds', 'call_id']);
const SAANIYA_EXPORT_COLS = [
  'summary',
  'call status',
  'status reason',
  'outcome status',
  'follow up required',
  'accepted',
  'rejected',
  'reject reason',
  'accept schedule',
];
function fileWithAnswers(c) {
  const a = agentByKey(c.agent);
  const inputs = a?.input_variables.map((v) => v.key) || [];
  if (a?.key === 'saaniya3_0_post_po_acceptance') {
    const out = [];
    for (const x of c.contacts) {
      const t = rowTiming(x.attempts_detail || []);
      const states = Object.fromEntries(rowStates(c, x).map((r) => [r.row, ROW_STATES[r.state]]));
      const outcome = contactOutcome(x);
      const outcomeGroup = OUTCOMES[outcome]?.group || '';
      const callStatusLabel = x.outputs?.call_status || OUTCOMES[outcome]?.label || '';
      const statusReasonLabel = x.outputs?.status_reason || noAnswers(x)?.label || x.reason || '';
      const items = x.items?.length ? rowsOf(a, x) : [{ row: x.row, values: {}, answer: null }];
      const reached = outcomeGroup === 'reached';
      const notReached = outcomeGroup === 'not_reached';
      for (const it of items) {
        const ra = it.answer && Object.keys(it.answer).length ? it.answer : null;
        const poId = it.values?.spo_id || x.primary_id || '';
        const outcomeStatus = ra?.outcome_status
          || (reached ? 'Needs Time / Callback' : x.outputs?.outcome_status)
          || (notReached ? 'No Response / Unreachable' : '');
        const accepted = ra?.accepted || x.outputs?.accepted || (notReached ? 'No' : '');
        const rejected = ra?.rejected || x.outputs?.rejected || (notReached ? 'No' : '');
        const followUp = ra?.follow_up_required || x.outputs?.follow_up_required || (reached || notReached ? 'Yes' : '');
        const rejectReason = ra?.reject_reason ?? x.outputs?.reject_reason ?? '';
        const acceptSchedule = ra?.accept_schedule ?? x.outputs?.accept_schedule ?? '';
        const summary = ra?.summary
          || x.outputs?.summary
          || (reached ? `PO ${poId} not covered before call ended.` : notReached && statusReasonLabel ? `Call not reached (${statusReasonLabel}) for PO ${poId}.` : '');
        out.push({
          _row: it.row,
          ...x.context,
          ...it.values,
          summary,
          'call status': callStatusLabel,
          'status reason': statusReasonLabel,
          'outcome status': outcomeStatus,
          'follow up required': followUp,
          accepted,
          rejected,
          'reject reason': rejectReason,
          'accept schedule': acceptSchedule,
          row_state: states[it.row] || states[x.row] || Object.values(states)[0] || '',
          dials: t.attempts || 0,
          talk_seconds: t.talk_seconds || 0,
          call_id: x.call_id || '',
        });
      }
    }
    for (const s of c.skipped_rows || []) {
      out.push({
        _row: s.row,
        ...s.values,
        summary: s.reason,
        'call status': 'Filtered Out',
        'status reason': s.reason,
        'outcome status': 'Not In Scope',
        'follow up required': 'No',
        accepted: 'No',
        rejected: 'No',
        'reject reason': '',
        'accept schedule': '',
        row_state: 'Skipped',
        dials: 0,
        talk_seconds: 0,
        call_id: '',
      });
    }
    out.sort((p, q) => p._row - q._row);
    const head = [...inputs, ...SAANIYA_EXPORT_COLS, 'row_state', 'dials', 'talk_seconds', 'call_id'];
    return { head, rows: out };
  }
  const flat = (o) => Object.entries(o || {}).filter(([, v]) => !Array.isArray(v));
  const callKeys = [...new Set(c.contacts.flatMap((x) => flat(callOutputs(a, x.outputs)).map(([k]) => k)))];
  const ansKeys = answerFields(a).filter((k) => k !== 'row');
  const out = [];
  for (const x of c.contacts) {
    const t = rowTiming(x.attempts_detail || []);
    const states = Object.fromEntries(rowStates(c, x).map((r) => [r.row, ROW_STATES[r.state]]));
    const base = { call_status: OUTCOMES[contactOutcome(x)]?.label || '', no_answers_reason: noAnswers(x)?.label || '', answers_from: x.answers_source === 'transcript' ? 'transcript' : hasOutputs(x) ? 'call' : '', dials: t.attempts || 0, talk_seconds: t.talk_seconds || 0, call_id: x.call_id || '' };
    const items = x.items?.length ? rowsOf(a, x) : [{ row: x.row, values: {}, answer: null }];
    // A reached call that ended before the agent covered a row (caller hung up early): the row says not covered, never blank.
    const reached = OUTCOMES[contactOutcome(x)]?.group === 'reached';
    const notCovered = Object.fromEntries((a?.output_variables.find((o) => o.key === answersKey(a))?.fields || []).filter((f) => f.type === 'enum' && f.options?.includes('not_covered')).map((f) => [f.key, 'not_covered']));
    for (const it of items) {
      const rowAnswer = it.answer && Object.keys(it.answer).length ? it.answer : x.items?.length && reached ? notCovered : it.answer;
      // Agent answers that share a name with a platform column are prefixed, so the platform call status always wins.
      const answers = Object.fromEntries([...flat(callOutputs(a, x.outputs)), ...Object.entries(rowAnswer || {})].map(([k, v]) => [PLATFORM_COLS.has(k) ? `answer_${k}` : k, v]));
      out.push({ _row: it.row, ...x.context, ...it.values, ...answers, ...base, row_state: states[it.row] || states[x.row] || Object.values(states)[0] || '' });
    }
  }
  for (const s of c.skipped_rows || []) out.push({ _row: s.row, ...s.values, row_state: 'Skipped', call_status: '', no_answers_reason: s.reason, answers_from: '', dials: 0, talk_seconds: 0, call_id: '' });
  out.sort((p, q) => p._row - q._row);
  const ren = (k) => (PLATFORM_COLS.has(k) ? `answer_${k}` : k);
  const head = [...inputs, 'row_state', 'call_status', 'no_answers_reason', 'answers_from', 'dials', 'talk_seconds', ...[...new Set([...callKeys, ...ansKeys].map(ren))], 'call_id'];
  return { head, rows: out };
}
on('GET', '/api/campaigns/:id/output-preview', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  const a = agentByKey(c.agent);
  const fileRes = fileWithAnswers(c);
  const conv = runOutputConverter(a, c, [], fileRes, a?.converters?.output || {});
  json(res, 200, {
    campaign_id: c.campaign_id,
    campaign: c.name,
    status: campaignStatus(c),
    agent_key: a?.key || c.agent,
    agent_label: a?.label || c.agent,
    converter: {
      mode: conv.mode,
      preset: conv.preset,
      label: conv.label,
      summary: conv.summary,
      source_shape: conv.source_shape,
      target_shape: conv.target_shape,
    },
    raw: conv.raw,
    converted: {
      columns: conv.columns,
      rows: conv.rows,
      total: conv.rows.length,
      sheets: conv.sheet_views,
    },
  });
});
on('GET', '/api/campaigns/:id/results.xlsx', ({ res, p, q }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  const a = agentByKey(c.agent);
  const fileRes = fileWithAnswers(c);
  if (q.get('view') === 'raw') {
    const conv = runOutputConverter(a, c, [], fileRes, a?.converters?.output || {});
    const cols = conv.raw.columns;
    file(res, writeXlsx([cols, ...conv.raw.rows.map((r) => cols.map((k) => r[k] ?? ''))], 'Agent Fetched'), XLSX, `${c.campaign_id}_agent_raw_outputs.xlsx`);
    return;
  }
  const sheetParam = q.get('sheet');
  if (sheetParam !== null && sheetParam !== '') {
    const conv = runOutputConverter(a, c, [], fileRes, a?.converters?.output || {});
    const views = conv.sheet_views || [];
    const hit = /^\d+$/.test(sheetParam) ? views[Number(sheetParam)] : views.find((v) => v.name === sheetParam);
    if (hit) {
      file(res, writeXlsx([hit.columns, ...hit.rows.map((r) => hit.columns.map((k) => r[k] ?? ''))], hit.name), XLSX, `${c.campaign_id}_${hit.name.replace(/[^A-Za-z0-9]+/g, '_')}.xlsx`);
      return;
    }
  }
  const { head, rows } = fileRes;
  file(res, writeXlsx([head, ...rows.map((r) => head.map((k) => r[k] ?? ''))], 'Results'), XLSX, `${c.campaign_id}_results.xlsx`);
});
on('GET', '/api/campaigns/:id/template.xlsx', ({ res, p }) => {
  const c = campaignById(p.id); const a = agentByKey(c?.agent); if (!a) return fail(res, 404, 'Campaign not found');
  file(res, writeXlsx(templateRows(a), 'Contacts'), XLSX, `${c.campaign_id}_template.xlsx`);
});
on('GET', '/api/campaigns/:id/responses.xlsx', ({ res, p }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  const { head, rows } = fileWithAnswers(c);
  file(res, writeXlsx([head, ...rows.map((r) => head.map((k) => r[k] ?? ''))], 'Results'), XLSX, `${c.campaign_id}_results.xlsx`);
});
on('GET', '/api/campaigns/:id/export.zip', ({ res, p, q }) => {
  const c = campaignById(p.id); if (!c) return fail(res, 404, 'Campaign not found');
  const include = (q.get('include') || 'transcripts,audio').split(',');
  const files = {};
  for (const x of c.contacts) {
    const call = x.call_id && callById(x.call_id); if (!call) continue;
    if (include.includes('transcripts')) files[`transcripts/${x.primary_id}.txt`] = call.events.filter((e) => e.kind.endsWith('_TURN')).map((e) => `${e.kind === 'AGENT_TURN' ? 'Agent' : 'Caller'}: ${e.text}`).join('\n');
    if (include.includes('audio')) files[`audio/${x.primary_id}.wav`] = wav(call.duration_seconds);
  }
  if (!Object.keys(files).length) files['README.txt'] = 'No calls connected yet.';
  file(res, zip(files), 'application/zip', `${c.campaign_id}.zip`);
});

// Clarix mock pairing: a sheet uploaded in the local Clarix becomes a Clarix-sourced
// campaign here and is dialled at once, as live.
// Clarix Stop on a sheet stops the Echo campaign made from it (ECHO-162); Echo's updates then flow back.
on('POST', '/__mock/clarix-stop', ({ res, body }) => {
  const c = campaigns.find((x) => x.clarix_batch_id === body.batchId); if (!c) return fail(res, 404, 'No Echo campaign for that sheet');
  c.stopped = true;
  let n = 0;
  for (const r of c.contacts) if (OPEN.has(r.status) && r.status !== 'calling' && r.status !== 'in_progress') { settleRow(c, r, 'cancelled', { reason: 'not_dialled_stopped' }); n++; }
  json(res, 200, { stopped: n, status: campaignStatus(c) });
}, { open: true });
on('POST', '/__mock/dial-script', ({ res, body }) => {
  for (const [phone, plan] of Object.entries(body.plan || {})) DIAL_SCRIPT.set(String(phone), plan.map((x) => [...x]));
  if (body.fast) { RETRY_DEMO_MS = 1500; WAIT_SCALE = 0.05; }
  json(res, 200, { queued: DIAL_SCRIPT.size, retry_ms: RETRY_DEMO_MS });
}, { open: true });
on('POST', '/__mock/clarix-batch', ({ res, body }) => {
  const a = agentByKey(body.agent);
  if (!a) return fail(res, 400, `Unknown agent ${body.agent}`);
  const c = {
    campaign_id: `${slug(a.label).replace(/_/g, '-')}-${body.batchId}-${randomUUID().slice(0, 8)}`, name: body.name,
    agent: a.key, org_id: a.org_id || 'org_moglix', provider: a.providers[0], source: 'clarix', direction: 'outbound', description: 'Submitted via clarix',
    created_at: nowIso(), clarix_batch_id: body.batchId, file_name: body.fileName || null, uploaded_by: body.uploadedBy || null,
    contacts: [],
  };
  const rows = (body.rows || []).map((r, i) => ({ ...fileRow(a, { ...(r.context || {}) }, i + 1), ref: r.primary_id, name: r.name, phone: String(r.phone || '').replace(/\D/g, '').slice(-10), bad: null }));
  c.file_rows = rows.length;
  c.contacts = markRepeats(a, groupRows(a, rows).map((g) => contactFrom(a, g)));
  // Rows that will never be dialled (bad data, repeated number) are final now: tell Clarix at once.
  for (const x of c.contacts) if (x.status === 'input_validation_failed') notifyClarix(c, x);
  claimCampaign(c.campaign_id); campaigns.push(c);
  json(res, 200, { campaign_id: c.campaign_id, dialled: dialCampaign(c) });
}, { open: true });

// Telephony, recordings, console calls
// Agents only see flows turned on in Settings, from providers that are turned on.
on('GET', '/ozonetel/campaigns', ({ res, q }) => json(res, 200, { campaigns: OZN_CAMPAIGNS.filter(inOrg(q)).filter((f) => f.enabled && f.direction !== 'inbound' && integrationsOf(orgOf(q))[f.provider]?.status === 'connected').map((f) => {
    const used = agents.filter((a) => (a.org_id || 'org_moglix') === (f.org_id || 'org_moglix') && a.ozonetel_campaign === f.name);
    return {
      ...f,
      owner: ORGS.find((o) => o.org_id === (f.org_id || 'org_moglix'))?.org_name || 'Moglix',
      provider_label: INTEGRATION_CATALOG.find((c) => c.key === f.provider)?.label || f.provider,
      used_by: used.map((a) => a.label),
      used_count: used.length,
    };
  }) }));
on('POST', '/ozonetel/start_call', ({ res, q, body }) => {
  if (!agentByKey(body.agent)) return fail(res, 400, 'Unknown agent');
  if (liveCall) return fail(res, 409, 'A call is already running');
  const org = orgOf(q);
  if (credits.view(org).balance <= 0) return fail(res, 402, 'The workspace is out of minutes/credits. Top up in Settings → Billing & Minutes to place test calls.');
  const id = startConsoleCall(body, org);
  json(res, 200, { status: 'success', custom_sid: id });
});
on('POST', '/webrtc/start_call', ({ res }) => fail(res, 501, 'Browser calls need the real voice backend; the local mock only simulates phone calls'));
on('GET', '/webrtc/recording/:sid/status', ({ res }) => json(res, 200, { ready: true }));
on('GET', '/webrtc/recording/:sid', ({ res, p, q }) => file(res, wav(callById(p.sid)?.duration_seconds), 'audio/wav', `${p.sid}.wav`, q.get('download') !== '1'), { open: true });

// ── Server ───────────────────────────────────────────────────────────────────
// Runs wherever the mock runs (node, the demo's service worker, the single file): seeded calls get their transcript read once.
fillFromTranscripts();
const credits = registerCredits({ on, json, fail, campaigns, agentByKey, orgOf, nowIso, rowStates, planOf, who: () => signedInEmail, isPlatformAdmin: () => (me() ? !!me().platform_admin : true) });
registerBuilder({ on, json, fail, file, multipart, agents, agentByKey, agentDefaults, orgOf, nowIso, who: () => signedInEmail, credits, pushAgent: (a) => pushAgent(a),
  flowsOf: (org) => OZN_CAMPAIGNS.filter((f) => f.org_id === org && f.enabled && f.direction !== 'inbound'), syncTargets });
const hookApi = registerHooks({ on, json, fail, agents, agentByKey, campaigns, orgOf, credits, uniqueName, claimCampaign, dialCampaign, groupRows, fileRow, contactFrom, markRepeats, simulate, record, answersFor: schemaOutputsFor, who: () => signedInEmail });
registerReports({ on, json, file, fail, campaigns, agents, agentByKey, users, orgOf, nowIso, rowStates, skippedRows: (c) => (c.skipped_rows || []).map((s) => ({ ...s, say: sayRow(agentByKey(c.agent), s.values) })),
  isDialled: (c, r) => !(r.status === 'input_validation_failed' || r.reason === 'data_validation_failed' || r.reason === 'duplicate_row' || !agentByKey(c.agent)?.ozonetel_campaign) && !!(r.attempts_detail?.length || ATTEMPTED.has(r.status)),
  isReached: (r) => (r.attempts_detail || []).some((a) => a.stream?.connected || a.mapped?.result === 'technical_drop') || HAS_CALL.has(r.status),
  // Call again from Follow ups: the contact goes back to the agent as a fresh dial.
  redial: (camp, row) => { Object.assign(row, { status: 'pending', reason: null, next_attempt_at: null, last_attempt_status: null, last_attempt_reason: null }); const was = [camp.stopped, camp.paused]; camp.stopped = camp.paused = false; setTimeout(() => { placeCampaignCall(camp, row); [camp.stopped, camp.paused] = was; }, 800); } });

function rbacBlock(method, pathname, effectiveOrg) {
  const u = me();
  if (!u || u.platform_admin) return '';
  const role = u.org_id === '*' ? 'org_admin' : (u.org_id === effectiveOrg ? u.role : null);
  if (!role) return 'You do not have access to this workspace';
  const meta = userMetaFor(effectiveOrg, u);
  const perms = resolvedRolePerms(effectiveOrg, meta.role_preset)?.permissions || {};
  const agentAdmin = !!u.agent_admin;
  const isRead = method === 'GET';
  const isExportPost = method === 'POST' && /\/(export|bad-rows\.xlsx)/.test(pathname);
  if (/^\/api\/admin\//.test(pathname)) {
    return 'Platform admin access is required';
  }
  if (/^\/api\/orgs\/[^/]+\/(credits|numbers)/.test(pathname) && !isRead) {
    const canBilling = role === 'org_admin' || (Array.isArray(perms.settings) && perms.settings.includes('billing'));
    if (!canBilling) return 'Billing, credits, and number purchases require Org Owner or Billing Admin access';
    return '';
  }
  if (/^\/api\/(agents|ai\/agent-builder)(\/|$)/.test(pathname) && pathname !== '/api/agents/schema' && pathname !== '/api/agents/meta') {
    if (role !== 'org_admin' && !agentAdmin) return 'Agent setup is restricted to admins';
  }
  if (/^\/api\/report\/retry-rules\//.test(pathname) && !isRead && role !== 'org_admin' && !agentAdmin) {
    return 'Retry rules can only be changed by admins';
  }
  if (/^\/api\/orgs\/[^/]+\/(users|groups|integrations|telephony|requests|rbac)/.test(pathname) && !isRead) {
    const canTeam = role === 'org_admin' || (Array.isArray(perms.team) && (perms.team.includes('invite') || perms.team.includes('manage_roles')));
    if (!canTeam) return 'Organization administration requires an admin role';
  }
  if (/^\/api\/orgs\/[^/]+\/(users|groups|rbac)/.test(pathname) && isRead && role !== 'org_admin') {
    const canViewTeam = Array.isArray(perms.team) && (perms.team.includes('view') || perms.team.includes('audit'));
    if (!canViewTeam) return 'Organization administration requires an admin role';
  }
  if ((/^\/api\/(report\/)?access/.test(pathname) && !isRead) && role !== 'org_admin') {
    return 'Organization administration requires an admin role';
  }
  if ((/^\/api\/orgs\/[^/]+\/(settings|data-policy)/.test(pathname) || /^\/api\/report\/(calling-rules|dnc|test-numbers|alerts|security)/.test(pathname)) && !isRead && role !== 'org_admin') {
    return 'Workspace settings can only be changed by admins';
  }
  if (role === 'user' && !isRead && !isExportPost) {
    return 'Read-only users cannot modify data, start campaigns, or place calls';
  }
  return '';
}

function tenantBlock(pathname, p, q, body, effectiveOrg) {
  if (p.key && /^\/api\/agents\//.test(pathname)) {
    const a = agents.find((x) => x.key === p.key);
    if (a && !belongsToOrg(a, effectiveOrg)) return 'Agent belongs to another workspace';
  }
  if (p.id && /^\/api\/(report\/)?campaigns\//.test(pathname)) {
    const c = campaignById(p.id);
    if (c && !belongsToOrg(c, effectiveOrg)) return 'Campaign belongs to another workspace';
  }
  if (p.id && /^\/api\/calls\//.test(pathname)) {
    const k = callById(p.id);
    if (k && !belongsToOrg(k, effectiveOrg)) return 'Call belongs to another workspace';
  }
  if (p.agent) {
    const a = agentByKey(p.agent);
    if (a && !belongsToOrg(a, effectiveOrg)) return 'Agent belongs to another workspace';
  }
  const qAgent = q?.get?.('agent');
  if (qAgent) {
    const a = agentByKey(qAgent);
    if (a && !belongsToOrg(a, effectiveOrg)) return 'Agent belongs to another workspace';
  }
  if (body?.agent) {
    const a = agentByKey(body.agent);
    if (a && !belongsToOrg(a, effectiveOrg)) return 'Agent belongs to another workspace';
  }
  return '';
}

function handler(port) {
  return (req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname === '/health') {
      return json(res, 200, port === BACKEND_PORT
        ? { status: 'ok', telephony: { ozonetel_configured: true } }
        : { status: 'ok', version: 'local-mock', base_url: `http://localhost:${port}` });
    }
    const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
    if (!route) return fail(res, 404, `No mock for ${req.method} ${url.pathname}`);
    const tok = url.searchParams.get('token') || '';
    if (!route.open && !tok) return fail(res, 401, 'Not signed in');
    if (tok.startsWith('local:')) {
      const parts = tok.split(':');
      if (parts[1]) {
        try { signedInEmail = decodeURIComponent(parts[1]).trim().toLowerCase(); } catch { /* noop */ }
      }
    }
    const p = Object.fromEntries(Object.entries(route.re.exec(url.pathname).groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    const wantOrg = url.searchParams.get('org_id');
    const pathOrg = p.org || '';
    const allowedOrgs = memberships();
    if (!route.open) {
      if (wantOrg && !allowedOrgs.some((o) => o.org_id === wantOrg)) return fail(res, 403, 'You do not have access to this workspace');
      if (pathOrg && !allowedOrgs.some((o) => o.org_id === pathOrg)) return fail(res, 403, 'You do not have access to this workspace');
    }
    const effectiveOrg = pathOrg || wantOrg || allowedOrgs[0]?.org_id || 'org_moglix';
    if (!route.open) {
      const rbacErr = rbacBlock(req.method, url.pathname, effectiveOrg);
      if (rbacErr) return fail(res, 403, rbacErr);
    }
    // Only workspace/platform admins may use Preview as.
    const curUser = me();
    const canPreview = !curUser || curUser.platform_admin || (curUser.org_id === effectiveOrg && curUser.role === 'org_admin');
    setPreview(canPreview ? req.headers['x-preview-as'] : null, accessActorFor(signedInEmail));
    const blocked = route.open ? '' : previewBlock(req.method, url.pathname);
    if (blocked) return fail(res, 403, blocked);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      let body = {};
      if ((req.headers['content-type'] || '').includes('application/json') && buf.length) {
        try { body = JSON.parse(buf.toString('utf8')); } catch { return fail(res, 400, 'Bad JSON'); }
      }
      if (!route.open) {
        const tenantErr = tenantBlock(url.pathname, p, url.searchParams, body, effectiveOrg);
        if (tenantErr) return fail(res, 403, tenantErr);
      }
      try { auditRequest(req.method, url.pathname, body, signedInEmail, effectiveOrg); } catch { /* never block a request on the log */ }
      try { route.fn({ req, res, url, q: url.searchParams, p, body, raw: buf }); }
      catch (e) { console.error(e); fail(res, 500, e.message); }
    });
  };
}

// The public demo runs this file in a service worker (mock/browser) and calls handler() directly.
if (!globalThis.__ECHO_DEMO__) {
  for (const port of [DATALOAD_PORT, BACKEND_PORT]) {
    http.createServer(handler(port)).listen(port, () => console.log(`[echo-mock] listening on http://localhost:${port}`));
  }
  console.log(`[echo-mock] ${agents.length} agents, ${campaigns.length} campaigns, ${calls.length} calls. Sign in with any email and password.`);
}
export { handler };
