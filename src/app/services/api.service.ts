import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService, Group, Me, OrgRole, OrgUser } from './auth.service';
import { API_BASE, ENDPOINTS, WEBRTC_BASE } from '../core/endpoints';

/**
 * The only thing in the app that talks to the backend.
 *
 * URLs and the host both come from core/endpoints.ts, so neither a path nor a
 * hostname appears anywhere else. Every call carries the same access token —
 * both backends verify it the same way — plus the current org id, which
 * voxlix-backend simply ignores since it has no tenant concept of its own.
 */
import type { HookView, ReportEmailsView } from '../components/integrations/integrations.types';

@Injectable({ providedIn: 'root' })
export class ApiService {
  private auth = inject(AuthService);
  private router = inject(Router);
  /** Set once the session-expiry redirect has fired, so a burst of requests that
   * all 401 together (e.g. every widget on a page refetching at once) triggers
   * exactly one sign-out and one navigation instead of one per request. */
  private loggingOut = false;

  /**
   * A 401 mid-session means the token expired or was revoked — every page just
   * showed that as a raw "HTTP 401" banner and left the stale token in place
   * (see auth.service.ts's signOut()). Login's own 401 (wrong password) must
   * NOT trigger this: isAuthenticated() is false at that point since there is
   * no token yet, so it falls through to the normal error banner on the login
   * form instead.
   */
  private checkUnauthorized(res: Response): void {
    if (res.status !== 401) return;
    if (!this.auth.isAuthenticated()) {
      this.loggingOut = false;
      return;
    }
    if (this.loggingOut) return;
    this.loggingOut = true;
    this.auth.signOut();
    this.router.navigate(['/login']);
  }

  /** Absolute base URL of the API. See API_BASE in core/endpoints.ts. */
  readonly apiBase = API_BASE;
  /** Absolute base URL for /webrtc/* routes. See WEBRTC_BASE in core/endpoints.ts. */
  readonly webrtcBase = WEBRTC_BASE;

  /** Absolute URL for an endpoint path, with the access token and any query params. */
  private apiUrl(path: string, params: Record<string, string> = {}, base: string = this.apiBase): string {
    const url = new URL(base + path, base || window.location.origin);
    url.searchParams.set('token', this.auth.accessToken());
    if (this.auth.currentOrgId()) url.searchParams.set('org_id', this.auth.currentOrgId());
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
    }
    return url.toString();
  }

  private async getJSON<T = any>(
    path: string,
    params: Record<string, string> = {},
    base?: string,
  ): Promise<T> {
    const res = await fetch(this.apiUrl(path, params, base));
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      this.checkUnauthorized(res);
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    return body;
  }

  private async sendJSON<T = any>(
    path: string,
    method: string,
    payload?: any,
    params: Record<string, string> = {},
    base?: string,
  ): Promise<T> {
    const res = await fetch(this.apiUrl(path, params, base), {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      this.checkUnauthorized(res);
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    return body;
  }

  // ── Auth ────────────────────────────────────────────────────────────────────

  login(email: string, password: string, sso?: 'microsoft' | 'google'): Promise<{ access_token: string; user_id: string }> {
    this.loggingOut = false;
    return this.sendJSON(ENDPOINTS.auth.login, 'POST', { email, password, ...(sso ? { sso } : {}) });
  }

  /** Every org the signed-in user belongs to — how the app discovers which one(s) to offer. */
  me(): Promise<Me> {
    return this.getJSON(ENDPOINTS.me);
  }

  // ── Campaign hook and report emails ─────────────────────────────────────────
  campaignHook(key: string, tail = '', method = 'GET', payload?: any): Promise<HookView> {
    return method === 'GET' ? this.getJSON(ENDPOINTS.agentHook(key, tail)) : this.sendJSON(ENDPOINTS.agentHook(key, tail), method, payload ?? {});
  }
  reportEmails(key: string, tail = '', method = 'GET', payload?: any): Promise<ReportEmailsView> {
    return method === 'GET' ? this.getJSON(ENDPOINTS.reportEmails(key, tail)) : this.sendJSON(ENDPOINTS.reportEmails(key, tail), method, payload ?? {});
  }

  // ── Org admin: users & groups ────────────────────────────────────────────────
  // org_admin-only server-side; orgId here is always the current org, sent for
  // routing only — the backend re-checks it against the caller's own membership.

  orgUsers(orgId: string): Promise<OrgUser[]> {
    return this.getJSON(ENDPOINTS.org.users(orgId));
  }
  inviteOrgUser(orgId: string, email: string, password: string, role: OrgRole): Promise<OrgUser> {
    return this.sendJSON(ENDPOINTS.org.users(orgId), 'POST', { email, password, role });
  }
  inviteMember(orgId: string, body: { email: string; display_name?: string; role_preset: string; scope?: any; view_pii?: boolean }): Promise<any> {
    return this.sendJSON(ENDPOINTS.org.inviteUser(orgId), 'POST', body);
  }
  resendOrgInvite(orgId: string, userId: string): Promise<OrgUser> {
    return this.sendJSON(ENDPOINTS.org.resendInvite(orgId, userId), 'POST', {});
  }
  updateOrgUserRole(orgId: string, userId: string, role: OrgRole): Promise<OrgUser> {
    return this.sendJSON(ENDPOINTS.org.userRole(orgId, userId), 'PATCH', { role });
  }
  updateUserAccess(orgId: string, userId: string, body: { role_preset?: string; scope?: any; view_pii?: boolean; display_name?: string }): Promise<OrgUser> {
    return this.sendJSON(ENDPOINTS.org.userAccess(orgId, userId), 'PATCH', body);
  }
  removeOrgUser(orgId: string, userId: string): Promise<void> {
    return this.sendJSON(ENDPOINTS.org.removeUser(orgId, userId), 'DELETE');
  }
  orgRbac(orgId: string): Promise<any> {
    return this.getJSON(ENDPOINTS.org.rbac(orgId));
  }
  createCustomRole(orgId: string, role: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.org.rbacRoles(orgId), 'POST', role);
  }
  updateCustomRole(orgId: string, roleId: string, role: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.org.rbacRole(orgId, roleId), 'PUT', role);
  }
  deleteCustomRole(orgId: string, roleId: string): Promise<void> {
    return this.sendJSON(ENDPOINTS.org.rbacRole(orgId, roleId), 'DELETE');
  }

  /** Platform-admin-only, not org-scoped — see admin-users.controller.ts. */
  setUserAgentAdmin(userId: string, agentAdmin: boolean): Promise<OrgUser> {
    return this.sendJSON(ENDPOINTS.admin.setAgentAdmin(userId), 'PATCH', { agent_admin: agentAdmin });
  }

  orgGroups(orgId: string): Promise<Group[]> {
    return this.getJSON(ENDPOINTS.org.groups(orgId));
  }
  createOrgGroup(orgId: string, name: string): Promise<Group> {
    return this.sendJSON(ENDPOINTS.org.groups(orgId), 'POST', { name });
  }
  renameOrgGroup(orgId: string, groupId: string, name: string, extra?: { description?: string; agent_keys?: string[] }): Promise<Group> {
    return this.sendJSON(ENDPOINTS.org.group(orgId, groupId), 'PATCH', { name, ...(extra || {}) });
  }
  deleteOrgGroup(orgId: string, groupId: string): Promise<void> {
    return this.sendJSON(ENDPOINTS.org.group(orgId, groupId), 'DELETE');
  }
  addGroupMember(orgId: string, groupId: string, userId: string): Promise<Group> {
    return this.sendJSON(ENDPOINTS.org.groupMembers(orgId, groupId), 'POST', { userId });
  }
  removeGroupMember(orgId: string, groupId: string, userId: string): Promise<Group> {
    return this.sendJSON(ENDPOINTS.org.groupMember(orgId, groupId, userId), 'DELETE');
  }

  // ── Health & call history ──────────────────────────────────────────────────

  /** No token: this is what the shell polls to show the API as up or down. */
  health(): Promise<any> {
    return fetch(this.apiBase + ENDPOINTS.health).then((r) => r.json());
  }
  /** Backend's own /health — the `telephony` block (Ozonetel-credentials status) only
   *  exists there, not on dataload's /health, so Call Console reads this instead. */
  webrtcHealth(): Promise<any> {
    return fetch(this.webrtcBase + ENDPOINTS.health).then((r) => r.json());
  }
  metrics(days = 30, agent = ''): Promise<any> {
    return this.getJSON(ENDPOINTS.metrics, { days: String(days), agent });
  }
  /** Calling report: same scope for the dashboard, any box's calls and the 14-column export. */
  private reportParams(scope: { from: string; to: string; agents: string[]; includeTests: boolean }, extra: Record<string, string> = {}): Record<string, string> {
    return { from: scope.from, to: scope.to, agents: scope.agents.join(','), include_tests: scope.includeTests ? '1' : '', campaign: (scope as any).campaign || '', unit: (scope as any).unit || '', ...extra };
  }
  callingReport(scope: { from: string; to: string; agents: string[]; includeTests: boolean }, f?: { q: string; cols: Record<string, string | string[] | { op: string; a?: string; b?: string }> }): Promise<any> {
    return this.getJSON(ENDPOINTS.callingReport.report, this.reportParams(scope, this.logParams(f)));
  }
  callingReportCalls(scope: { from: string; to: string; agents: string[]; includeTests: boolean }, box: string, skip: number, limit: number, f?: { q: string; cols: Record<string, string | string[] | { op: string; a?: string; b?: string }> }): Promise<any> {
    return this.getJSON(ENDPOINTS.callingReport.calls, this.reportParams(scope, { box, skip: String(skip), limit: String(limit), ...this.logParams(f) }));
  }
  async reportTestNumbers(): Promise<string[]> { return (await this.getJSON(ENDPOINTS.callingReport.testNumbers)).numbers ?? []; }
  async saveReportTestNumbers(numbers: string[]): Promise<string[]> { return (await this.sendJSON(ENDPOINTS.callingReport.testNumbers, 'PUT', { numbers })).numbers ?? []; }
  // ── Calling report extras: column values, tasks, custom stats, follow-up checklist ──
  reportColumnValues(scope: any, box: string, f: any, column: string, search = ''): Promise<any[]> { return this.getJSON('/api/report/calls/values', this.reportParams(scope, { box, column, vq: search, ...this.logParams(f) })).then((d: any) => d.values ?? []); }
  reportTasks(scope: any): Promise<any> { return this.getJSON('/api/report/tasks', this.reportParams(scope)); }
  reportAgentStats(): Promise<any> { return this.getJSON('/api/report/agent-stats'); }
  saveReportAgentStats(agent: string, stats: any[]): Promise<any> { return this.sendJSON(`/api/report/agent-stats/${encodeURIComponent(agent)}`, 'PUT', { stats }); }
  followChecklist(show: string, kind: string): Promise<any> { return this.getJSON('/api/report/follow-ups/checklist', { show, kind }); }
  async followChecklistExport(show: string, kind: string): Promise<Blob> { const r = await fetch(this.apiUrl('/api/report/follow-ups/export.xlsx', { show, kind })); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); }
  // ── Shared screens: campaigns, follow ups, new campaign ──
  reportCampaigns(p: { from: string | null; to: string | null; state: string; q: string; skip: number; limit: number; source?: string }): Promise<any> {
    return this.getJSON('/api/report/campaigns', { from: p.from || '', to: p.to || '', state: p.state, q: p.q, source: p.source || '', skip: String(p.skip), limit: String(p.limit) });
  }
  reportCampaign(id: string): Promise<any> { return this.getJSON(`/api/report/campaigns/${encodeURIComponent(id)}`); }
  stopReportCampaign(id: string): Promise<any> { return this.sendJSON(`/api/report/campaigns/${encodeURIComponent(id)}/stop`, 'POST'); }
  reportFollowUps(tab: string, show: string): Promise<any> { return this.getJSON('/api/report/follow-ups', { tab, show }); }
  reportFollowUpAct(id: string, action: string): Promise<any> { return this.sendJSON(`/api/report/follow-ups/${encodeURIComponent(id)}`, 'POST', { action }); }
  newCampaignAgents(): Promise<any> { return this.getJSON('/api/report/new-campaign/agents'); }
  newCampaignTips(agent: string): Promise<any> { return this.getJSON('/api/report/new-campaign/tips', { agent }); }
  retryRules(): Promise<any> { return this.getJSON('/api/report/retry-rules'); }
  callingRules(): Promise<any> { return this.getJSON('/api/report/calling-rules'); }
  // Wave 1: do-not-call list, alerts, call handling, re-running answers, diagnostics.
  dncLoad(q = ''): Promise<any> { return this.getJSON('/api/report/dnc', { q }); }
  dncAdd(e: any): Promise<any> { return this.sendJSON('/api/report/dnc', 'POST', e); }
  dncRemove(phone: string, reason: string): Promise<any> { return this.sendJSON('/api/report/dnc/remove', 'POST', { phone, reason }); }
  dncAuto(auto: boolean): Promise<any> { return this.sendJSON('/api/report/dnc/settings', 'PUT', { auto }); }
  alerts(): Promise<any> { return this.getJSON('/api/report/alerts'); }
  saveAlerts(rules: any[]): Promise<any> { return this.sendJSON('/api/report/alerts', 'PUT', { rules }); }
  pauseReportCampaign(id: string): Promise<any> { return this.sendJSON(`/api/report/campaigns/${encodeURIComponent(id)}/pause`, 'POST', {}); }
  resumeReportCampaign(id: string): Promise<any> { return this.sendJSON(`/api/report/campaigns/${encodeURIComponent(id)}/resume`, 'POST', {}); }
  callHandling(agent: string): Promise<any> { return this.getJSON(`/api/report/call-handling/${encodeURIComponent(agent)}`); }
  saveCallHandling(agent: string, h: any): Promise<any> { return this.sendJSON(`/api/report/call-handling/${encodeURIComponent(agent)}`, 'PUT', h); }
  rerunCalls(scope: any, box: string, f?: any): Promise<any> { return this.sendJSON('/api/report/calls/rerun', 'POST', {}, this.reportParams(scope, { box, ...this.logParams(f) })); }
  // Wave 2: quality checks, persona tests, versions and the A/B split, contact memory.
  quality(a: string): Promise<any> { return this.getJSON(`/api/report/quality/${encodeURIComponent(a)}`); }
  saveQuality(a: string, cfg: any): Promise<any> { return this.sendJSON(`/api/report/quality/${encodeURIComponent(a)}`, 'PUT', cfg); }
  agentTests(a: string): Promise<any> { return this.getJSON(`/api/report/tests/${encodeURIComponent(a)}`); }
  runAgentTests(a: string, ids: string[], version: number): Promise<any> { return this.sendJSON(`/api/report/tests/${encodeURIComponent(a)}/run`, 'POST', { ids, version }); }
  agentTestsFromCalls(a: string): Promise<any> { return this.sendJSON(`/api/report/tests/${encodeURIComponent(a)}/from-calls`, 'POST', {}); }
  agentVersions(a: string): Promise<any> { return this.getJSON(`/api/report/versions/${encodeURIComponent(a)}`); }
  saveAgentDraft(a: string, d: any): Promise<any> { return this.sendJSON(`/api/report/versions/${encodeURIComponent(a)}/draft`, 'PUT', d); }
  publishAgentDraft(a: string): Promise<any> { return this.sendJSON(`/api/report/versions/${encodeURIComponent(a)}/publish`, 'POST', {}); }
  splitAgentVersions(a: string, s: any): Promise<any> { return this.sendJSON(`/api/report/versions/${encodeURIComponent(a)}/split`, 'PUT', s); }
  // Wave 3: live calls, telephony and slots, the copilot.
  // Action needed: manual work beside the agent's queue.
  actionNeeded(p: any): Promise<any> { return this.getJSON('/api/report/follow-ups/actions', this.reportParams({ from: new Date(0).toISOString(), to: new Date().toISOString(), agents: [], includeTests: false }, p)); }
  // Enterprise shell: bulk actions, Supplier 360, security center, audit log.
  actionBulk(ids: string[], a: any): Promise<any> { return this.sendJSON('/api/report/follow-ups/actions/bulk', 'POST', { ids, ...a }); }
  supplier(phone: string): Promise<any> { return this.getJSON(`/api/report/supplier/${encodeURIComponent(phone)}`, this.reportParams({ from: new Date(0).toISOString(), to: new Date().toISOString(), agents: [], includeTests: false })); }
  security(): Promise<any> { return this.getJSON('/api/report/security'); }
  saveSecurity(s: any): Promise<any> { return this.sendJSON('/api/report/security', 'PUT', s); }
  testSso(s: any): Promise<any> { return this.sendJSON('/api/report/security/sso/test', 'POST', s); }
  scimToken(): Promise<any> { return this.sendJSON('/api/report/security/scim/token', 'POST', {}); }
  deleteContact(b: any): Promise<any> { return this.sendJSON('/api/report/security/delete-contact', 'POST', b); }
  // Team and access: org, sub-orgs, teams, people, roles and user types. `as` previews the screen as another person.
  /** Who the app is showing itself as (Preview as), with what they can do. */
  accessMe(): Promise<any> { return this.getJSON('/api/report/access/me'); }
  access(as: string): Promise<any> { return this.getJSON('/api/report/access', as ? { as } : {}); }
  accessSend(method: 'POST' | 'PUT' | 'DELETE', path: string, body: any, as: string): Promise<any> { return this.sendJSON(`/api/report/access/${path}`, method, method === 'DELETE' ? undefined : body, as ? { as } : {}); }
  auditLog(p: any): Promise<any> { return this.getJSON('/api/report/audit', p); }
  async auditExport(p: any): Promise<Blob> { const r = await fetch(this.apiUrl('/api/report/audit/export.xlsx', p)); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); }
  actionAct(id: string, a: any): Promise<any> { return this.sendJSON(`/api/report/follow-ups/actions/${encodeURIComponent(id)}`, 'POST', a); }
  async actionExport(p: any): Promise<Blob> { const r = await fetch(this.apiUrl('/api/report/follow-ups/actions/export.xlsx', this.reportParams({ from: new Date(0).toISOString(), to: new Date().toISOString(), agents: [], includeTests: false }, p))); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); }
  liveCalls(): Promise<any> { return this.getJSON('/api/report/live'); }
  liveAct(id: string, action: string, body: any = {}): Promise<any> { return this.sendJSON(`/api/report/live/${encodeURIComponent(id)}/${action}`, 'POST', body); }
  telephony(): Promise<any> { return this.getJSON('/api/report/telephony'); }
  telTest(b: any): Promise<any> { return this.sendJSON('/api/report/telephony/test', 'POST', b); }
  telConnect(b: any): Promise<any> { return this.sendJSON('/api/report/telephony/connect', 'POST', b); }
  telDisconnect(key: string): Promise<any> { return this.sendJSON(`/api/report/telephony/${encodeURIComponent(key)}/disconnect`, 'POST', {}); }
  telSlots(b: any): Promise<any> { return this.sendJSON('/api/report/telephony/slots', 'PUT', b); }
  askCalls(scope: any, box: string, f: any, q: string): Promise<any> { return this.sendJSON('/api/report/copilot', 'POST', { q }, this.reportParams(scope, { box, ...this.logParams(f) })); }
  callMemory(id: string): Promise<any> { return this.getJSON(`/api/report/call/${encodeURIComponent(id)}/memory`); }
  callDiagnostics(id: string): Promise<any> { return this.getJSON(`/api/report/call/${encodeURIComponent(id)}/diagnostics`); }
  // Agent data sources: connect a system, map fields, group lines into calls, schedule runs.
  dsCatalog(): Promise<any> { return this.getJSON('/api/report/data-sources/catalog'); }
  dsLoad(agent: string): Promise<any> { return this.getJSON(`/api/report/data-sources/${encodeURIComponent(agent)}`); }
  dsSave(agent: string, setup: any): Promise<any> { return this.sendJSON(`/api/report/data-sources/${encodeURIComponent(agent)}`, 'PUT', setup); }
  dsTest(conn: any): Promise<any> { return this.sendJSON('/api/report/data-sources/test', 'POST', conn); }
  dsPreview(agent: string, setup: any): Promise<any> { return this.sendJSON(`/api/report/data-sources/${encodeURIComponent(agent)}/preview`, 'POST', setup); }
  dsRun(agent: string): Promise<any> { return this.sendJSON(`/api/report/data-sources/${encodeURIComponent(agent)}/run`, 'POST', { by: 'Run now' }); }
  saveCallingRule(code: string, rule: any): Promise<any> { return this.sendJSON(`/api/report/calling-rules/${encodeURIComponent(code)}`, 'PUT', rule); }
  resetCallingRule(code: string): Promise<any> { return this.sendJSON(`/api/report/calling-rules/${encodeURIComponent(code)}/reset`, 'POST', {}); }
  retryPreview(rule: any, country: string, startHour?: number): Promise<any> { return this.sendJSON('/api/report/retry-rules/preview', 'POST', { rule, country, start_hour: startHour }); }
  saveRetryRule(agent: string, rule: any): Promise<any> { return this.sendJSON(`/api/report/retry-rules/${encodeURIComponent(agent)}`, 'PUT', rule); }
  newCampaignRecheck(agent: string, rows: unknown): Promise<any> { return this.sendJSON('/api/report/new-campaign/recheck', 'POST', { rows }, { agent }); }
  async newCampaignTemplate(agent: string): Promise<Blob> { const r = await fetch(this.apiUrl('/api/report/new-campaign/template.xlsx', { agent })); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob(); }
  newCampaignSlots(agent: string, country: string, date: string): Promise<any> { return this.getJSON('/api/report/new-campaign/slots', { agent, country, date }); }
  newCampaignEstimate(b: { calls: number; when: string; country: string }): Promise<any> { return this.sendJSON('/api/report/new-campaign/estimate', 'POST', b); }
  async newCampaignBadRows(columns: string[], rows: unknown[]): Promise<Blob> {
    const r = await fetch(this.apiUrl('/api/report/new-campaign/bad-rows.xlsx'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ columns, rows }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.blob();
  }
  async newCampaignPost(step: 'check' | 'start', agent: string, file: File, extra: Record<string, string> = {}): Promise<any> {
    const fd = new FormData(); Object.entries(extra).forEach(([k, v]) => fd.append(k, v)); fd.append('file', file, file.name);
    const r = await fetch(this.apiUrl(`/api/report/new-campaign/${step}`, { agent }), { method: 'POST', body: fd }); const body = await r.json().catch(() => ({}));
    if (!r.ok) { this.checkUnauthorized(r); throw new Error(body.error || `HTTP ${r.status}`); } return body;
  }
  private logParams(f?: { q: string; cols: Record<string, string | string[] | { op: string; a?: string; b?: string }> }): Record<string, string> { return f ? { q: f.q, filters: Object.keys(f.cols).length ? JSON.stringify(f.cols) : '' } : {}; }
  /** One call page: a call by report row id, its recording, and a person's change of outcome. */
  callDetail(id: string): Promise<any> { return this.getJSON(`/api/report/call/${encodeURIComponent(id)}`); }
  callSteps(id: string): Promise<any> { return this.getJSON(`/api/report/call/${encodeURIComponent(id)}/steps`); }
  sendCallMessage(id: string, m: any): Promise<any> { return this.sendJSON(`/api/report/call/${encodeURIComponent(id)}/messages`, 'POST', m); }
  changeCallOutcome(id: string, status_reason: string, note: string): Promise<any> { return this.sendJSON(`/api/report/call/${encodeURIComponent(id)}/outcome`, 'PATCH', { status_reason, note }); }
  async callInputFile(id: string): Promise<Blob> {
    const res = await fetch(this.apiUrl(`/api/report/call/${encodeURIComponent(id)}/input.xlsx`));
    if (!res.ok) { this.checkUnauthorized(res); throw new Error(`HTTP ${res.status}`); }
    return res.blob();
  }
  async callOutputFile(id: string): Promise<Blob> {
    const res = await fetch(this.apiUrl(`/api/report/call/${encodeURIComponent(id)}/output.xlsx`));
    if (!res.ok) { this.checkUnauthorized(res); throw new Error(`HTTP ${res.status}`); }
    return res.blob();
  }
  async recordingBlob(path: string): Promise<Blob> {
    const res = await fetch(this.apiUrl(path, {}, this.webrtcBase));
    if (!res.ok) { this.checkUnauthorized(res); throw new Error(`HTTP ${res.status}`); }
    return res.blob();
  }
  async callingReportExport(scope: { from: string; to: string; agents: string[]; includeTests: boolean }, box: string, f?: { q: string; cols: Record<string, string | string[] | { op: string; a?: string; b?: string }> }): Promise<Blob> {
    const res = await fetch(this.apiUrl(ENDPOINTS.callingReport.export, this.reportParams(scope, { box, ...this.logParams(f) })));
    if (!res.ok) { this.checkUnauthorized(res); throw new Error(`HTTP ${res.status}`); }
    return res.blob();
  }
  // ── Reports and follow ups ─────────────────────────────────

  /** The Overview numbers split by campaign, agent, day or a column of the uploaded files. */
  reportSummary(params: Record<string, string> = {}): Promise<any> {
    return this.getJSON(ENDPOINTS.reports.summary, params);
  }
  /** The contacts behind one stat or one result of the report. */
  reportRows(params: Record<string, string> = {}): Promise<any> {
    return this.getJSON(ENDPOINTS.reports.rows, params);
  }
  /** The same report as a spreadsheet with five tabs. */
  reportExportUrl(params: Record<string, string> = {}): string {
    return this.apiUrl(ENDPOINTS.reports.exportXlsx, params);
  }
  reportSchedules(): Promise<any> {
    return this.getJSON(ENDPOINTS.reports.schedules);
  }
  createReportSchedule(body: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.reports.schedules, 'POST', body);
  }
  updateReportSchedule(id: string, body: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.reports.schedule(id), 'PATCH', body);
  }
  deleteReportSchedule(id: string): Promise<any> {
    return this.sendJSON(ENDPOINTS.reports.schedule(id), 'DELETE');
  }
  sendReportNow(id: string): Promise<any> {
    return this.sendJSON(ENDPOINTS.reports.sendNow(id), 'POST', {});
  }
  followUps(state: 'open' | 'done' = 'open'): Promise<any> {
    return this.getJSON(ENDPOINTS.followUps.list, { state });
  }
  updateFollowUp(campaignId: string, contactId: string, body: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.followUps.one(campaignId, contactId), 'PATCH', body);
  }
  followUpCallAgain(campaignId: string, contactId: string, body: any = {}): Promise<any> {
    return this.sendJSON(ENDPOINTS.followUps.callAgain(campaignId, contactId), 'POST', body);
  }

  calls(params: Record<string, string> = {}): Promise<any> {
    return this.getJSON(ENDPOINTS.calls, params);
  }
  call(id: string): Promise<any> {
    return this.getJSON(ENDPOINTS.call(id));
  }
  /** Runs (or re-runs) LLM analysis for one call and returns the saved result. */
  analyzeCall(id: string): Promise<any> {
    return this.sendJSON(ENDPOINTS.analyzeCall(id), 'POST');
  }
  /** Newest in-flight call, transcript attached. Polled by the console on phone channels.
   *  Backend-only — it's tracking a call backend itself is driving, regardless of which
   *  service placed the outbound dial. See webrtcBase. */
  liveCall(source?: string): Promise<any> {
    return this.getJSON(ENDPOINTS.live, source ? { source } : {}, this.webrtcBase);
  }

  // ── Agents ─────────────────────────────────────────────────────────────────

  agents(): Promise<any> {
    return this.getJSON(ENDPOINTS.agents.forTester, {}, this.webrtcBase);
  }
  agentList(archived = false): Promise<any> {
    return this.getJSON(ENDPOINTS.agents.list, archived ? { archived: '1' } : {});
  }
  /** Bring an archived agent back with its prompt and fields. */
  restoreAgent(key: string): Promise<any> {
    return this.sendJSON(`${ENDPOINTS.agents.remove(key)}/restore`, 'POST', {});
  }
  agentMeta(): Promise<any> {
    return this.getJSON(ENDPOINTS.agents.meta);
  }
  agentDetail(key: string): Promise<any> {
    return this.getJSON(ENDPOINTS.agents.detail(key));
  }
  createAgent(body: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.create, 'POST', body);
  }
  updateAgent(key: string, body: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.update(key), 'PUT', body);
  }
  deleteAgent(key: string): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.remove(key), 'DELETE');
  }
  refreshAgents(): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.refresh, 'POST');
  }
  /** Prompt only. Voice is its own field on the agent — see updateAgent. */
  saveAgentSections(key: string, sections: any[]): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.sections(key), 'PUT', { sections });
  }
  agentGenerated(key: string): Promise<any> {
    return this.getJSON(ENDPOINTS.agents.generated(key));
  }
  saveAgentInputs(key: string, variables: any[]): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.inputs(key), 'PUT', { variables });
  }
  saveAgentOutputs(key: string, variables: any[]): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.outputs(key), 'PUT', { variables });
  }
  previewAgentPrompt(key: string, body: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.preview(key), 'POST', body);
  }
  /** Permanent once it succeeds — 409 if the agent is already synced. */
  syncAgent(key: string, platformKey: string): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.sync(key), 'POST', { platform_key: platformKey });
  }
  /** Simulate post-call WhatsApp dispatch through Kaleyra WABA API. */
  testAgentWhatsapp(key: string, body: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.whatsappTest(key), 'POST', body);
  }
  /** Enabled sync platforms for this org — empty means no third party, hide Sync entirely. */
  orgSyncPlatforms(orgId: string): Promise<{ platform_key: string; label: string }[]> {
    return this.getJSON(ENDPOINTS.org.syncPlatforms(orgId));
  }

  setSyncPlatform(orgId: string, key: string, body: { connected: boolean; url?: string }): Promise<any> {
    return this.sendJSON(ENDPOINTS.org.syncPlatform(orgId, key), 'PUT', body);
  }
  /** Workspace, telephony, calling defaults and data settings. */
  orgSettings(orgId: string): Promise<any> { return this.getJSON(ENDPOINTS.org.settings(orgId)); }
  saveOrgSettings(orgId: string, body: any): Promise<any> { return this.sendJSON(ENDPOINTS.org.settings(orgId), 'PUT', body); }
  /** Telephony providers and result destinations, each with its setup fields and checks. */
  integrations(orgId: string): Promise<any[]> { return this.getJSON(ENDPOINTS.org.integrations(orgId)); }
  /** Runs the integration's checks against the real service; a passing run returns a token that saving needs. */
  checkIntegration(orgId: string, key: string, config: Record<string, string>): Promise<any> { return this.sendJSON(ENDPOINTS.org.integrationCheck(orgId, key), 'POST', { config }); }
  saveIntegration(orgId: string, key: string, token: string): Promise<any> { return this.sendJSON(ENDPOINTS.org.integration(orgId, key), 'PUT', { token }); }
  setIntegrationEnabled(orgId: string, key: string, enabled: boolean): Promise<any> { return this.sendJSON(ENDPOINTS.org.integration(orgId, key), 'PATCH', { enabled }); }
  removeIntegration(orgId: string, key: string): Promise<any> { return this.sendJSON(ENDPOINTS.org.integration(orgId, key), 'DELETE'); }
  /** Every calling flow fetched from the workspace's telephony providers; only enabled ones reach agents. */
  telephonyFlows(orgId: string): Promise<any> { return this.getJSON(ENDPOINTS.org.flows(orgId)); }
  fetchFlows(orgId: string, provider: string): Promise<any> { return this.sendJSON(ENDPOINTS.org.fetchFlows(orgId, provider), 'POST', {}); }
  setFlowEnabled(orgId: string, name: string, enabled: boolean): Promise<any> { return this.sendJSON(ENDPOINTS.org.flow(orgId, name), 'PUT', { enabled }); }
  /** What is kept, where, and the outside rules (storage lock, lifecycle, provider copy) that limit it. */
  dataPolicy(orgId: string): Promise<any[]> { return this.getJSON(ENDPOINTS.org.dataPolicy(orgId)); }

  // ── Campaigns ──────────────────────────────────────────────────────────────

  campaigns(archived = false): Promise<any> {
    return this.getJSON(ENDPOINTS.campaigns.list, archived ? { archived: '1' } : {});
  }
  /** Bring an archived campaign back to the list. */
  restoreCampaign(id: string): Promise<any> {
    return this.sendJSON(`${ENDPOINTS.campaigns.detail(id)}/restore`, 'POST', {});
  }
  campaign(id: string): Promise<any> {
    return this.getJSON(ENDPOINTS.campaigns.detail(id));
  }
  createCampaign(body: any): Promise<any> {
    return this.sendJSON(ENDPOINTS.campaigns.create, 'POST', body);
  }
  deleteCampaign(id: string): Promise<any> {
    return this.sendJSON(ENDPOINTS.campaigns.remove(id), 'DELETE');
  }
  campaignContacts(id: string): Promise<any> {
    return this.getJSON(ENDPOINTS.campaigns.contacts(id));
  }
  /** Every uploaded row of a campaign with its own state: the unit of work when several rows share a call. */
  campaignRows(id: string): Promise<any> {
    return this.getJSON(ENDPOINTS.campaigns.rows(id));
  }
  campaignResponses(id: string): Promise<any> {
    return this.getJSON(ENDPOINTS.campaigns.responses(id));
  }
  /** One contact's outputs, transcript and audio availability. */
  campaignContactDetail(id: string, primaryId: string): Promise<any> {
    return this.getJSON(ENDPOINTS.campaigns.contactDetail(id, primaryId));
  }
  dialCampaign(id: string): Promise<any> {
    return this.sendJSON(ENDPOINTS.campaigns.dial(id), 'POST');
  }
  stopCampaign(id: string): Promise<any> {
    return this.sendJSON(ENDPOINTS.campaigns.stop(id), 'POST');
  }

  /**
   * A real upload always dials — the backend has no store-only path.
   *
   * `mapping` is column name -> sheet column index, as confirmed by the operator
   * on the mapping screen. Omitted, the backend re-derives its own proposal.
   */
  /** Upload a file to an agent endpoint (check-file, references) with extra form fields. */
  async postFile(path: string, file: File, fields: Record<string, string> = {}): Promise<any> {
    const form = new FormData();
    form.append('file', file);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const res = await fetch(this.apiUrl(path), { method: 'POST', body: form });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { this.checkUnauthorized(res); throw new Error(body.error || `HTTP ${res.status}`); }
    return body;
  }
  /** Without a plan the agent's saved Input file settings are used. */
  checkAgentFile(key: string, file: File, plan?: any): Promise<any> {
    return this.postFile(ENDPOINTS.agents.checkFile(key), file, plan ? { plan: JSON.stringify(plan) } : {});
  }
  inferAgentSheet(key: string, file: File, kind: 'input' | 'output' = 'input'): Promise<any> {
    return this.postFile(`/api/agents/${encodeURIComponent(key)}/infer-sheet`, file, { kind });
  }
  enrichments(): Promise<any> {
    return this.getJSON('/api/enrichments');
  }
  createEnrichment(cfg: any): Promise<any> {
    return this.sendJSON('/api/enrichments', 'POST', cfg || {});
  }
  updateEnrichment(id: string, cfg: any): Promise<any> {
    return this.sendJSON(`/api/enrichments/${encodeURIComponent(id)}`, 'PUT', cfg || {});
  }
  deleteEnrichment(id: string): Promise<any> {
    return this.sendJSON(`/api/enrichments/${encodeURIComponent(id)}`, 'DELETE');
  }
  testAgentEnrichment(key: string, cfg: any): Promise<any> {
    return this.sendJSON(`/api/agents/${encodeURIComponent(key)}/enrichment/test`, 'POST', cfg || {});
  }
  testAgentConverter(key: string, side: 'input' | 'output', cfg: any): Promise<any> {
    return this.sendJSON(`/api/agents/${encodeURIComponent(key)}/converter/test`, 'POST', { side, ...(cfg || {}) });
  }
  addAgentReference(key: string, file: File, scope: string): Promise<any> {
    return this.postFile(ENDPOINTS.agents.references(key), file, { scope });
  }
  addAgentReferenceSource(
    key: string,
    payload: { kind: 'text' | 'url'; name?: string; content?: string; url?: string; auto_refresh?: boolean; scope: string },
  ): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.references(key), 'POST', payload);
  }
  updateAgentReference(
    key: string,
    id: string,
    payload: { name?: string; content?: string; url?: string; auto_refresh?: boolean },
  ): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.reference(key, id), 'PUT', payload);
  }
  removeAgentReference(key: string, id: string): Promise<any> {
    return this.sendJSON(ENDPOINTS.agents.reference(key, id), 'DELETE');
  }

  async uploadContacts(
    id: string,
    file: File,
    opts: { dryRun?: boolean; mapping?: Record<string, number | null> } = {},
  ): Promise<any> {
    const form = new FormData();
    form.append('file', file);
    if (opts.mapping) form.append('mapping', JSON.stringify(opts.mapping));
    const res = await fetch(
      this.apiUrl(ENDPOINTS.campaigns.upload(id), {
        dry_run: opts.dryRun ? 'true' : 'false',
      }),
      { method: 'POST', body: form },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      this.checkUnauthorized(res);
      throw new Error(body.error || `HTTP ${res.status}`);
    }
    return body;
  }

  // ── Credits, requests and numbers ──────────────────────────────────────────

  credits(orgId: string): Promise<any> { return this.getJSON(ENDPOINTS.org.credits(orgId)); }
  buyCredits(orgId: string, pack: string, method: string): Promise<any> { return this.sendJSON(ENDPOINTS.org.buyCredits(orgId), 'POST', { pack, method }); }
  setAutoTopup(orgId: string, body: { on: boolean; pack: string; below: number }): Promise<any> { return this.sendJSON(ENDPOINTS.org.autoTopup(orgId), 'PUT', body); }
  saveCreditCaps(orgId: string, body: { low_minutes_at?: number; per_campaign_minutes?: number; per_team_minutes?: number }): Promise<any> {
    return this.sendJSON(ENDPOINTS.org.creditCaps(orgId), 'PUT', body);
  }
  spendCredits(orgId: string, body: { kind: string; label: string; credits?: number; ref?: string }): Promise<any> { return this.sendJSON(ENDPOINTS.org.spend(orgId), 'POST', body); }
  createRequest(orgId: string, body: { kind: string; title: string; details: string }): Promise<any> { return this.sendJSON(ENDPOINTS.org.requests(orgId), 'POST', body); }
  acceptRequest(orgId: string, id: string): Promise<any> { return this.sendJSON(ENDPOINTS.org.acceptRequest(orgId, id), 'POST', {}); }
  cancelRequest(orgId: string, id: string): Promise<any> { return this.sendJSON(ENDPOINTS.org.cancelRequest(orgId, id), 'POST', {}); }
  updateRequest(orgId: string, id: string, body: any): Promise<any> { return this.sendJSON(ENDPOINTS.org.request(orgId, id), 'PATCH', body); }
  availableNumbers(): Promise<any> { return this.getJSON(ENDPOINTS.numbersAvailable); }
  buyNumber(orgId: string, number: string): Promise<any> { return this.sendJSON(ENDPOINTS.org.numbers(orgId), 'POST', { number }); }

  // ── Build and change agents with AI ────────────────────────────────────────

  /** Files go as file_0..n with an optional kind_n the person picked. */
  async builderAnalyze(prompt: string, pack: string, files: { file: File; kind?: string }[]): Promise<any> {
    const form = new FormData();
    form.append('prompt', prompt); form.append('pack', pack);
    files.forEach((f, i) => { form.append(`file_${i}`, f.file, f.file.name); if (f.kind) form.append(`kind_${i}`, f.kind); });
    const res = await fetch(this.apiUrl(ENDPOINTS.builder.analyze), { method: 'POST', body: form });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { this.checkUnauthorized(res); throw new Error(body.error || `HTTP ${res.status}`); }
    return body;
  }
  builderAnswers(session: string, answers: Record<string, any>): Promise<any> { return this.sendJSON(ENDPOINTS.builder.answers(session), 'POST', { answers }); }
  builderCreate(session: string, label: string): Promise<any> { return this.sendJSON(ENDPOINTS.builder.create(session), 'POST', { label }); }
  aiEditAgent(key: string, body: { instruction: string; sections?: any[]; outputs?: any[]; inputs?: any[] }): Promise<any> { return this.sendJSON(ENDPOINTS.agents.aiEdit(key), 'POST', body); }

  // ── Telephony ──────────────────────────────────────────────────────────────

  ozonetelCampaigns(outboundOnly = true): Promise<any> {
    return this.getJSON(ENDPOINTS.ozonetel.campaigns, {
      outbound_only: outboundOnly ? 'true' : 'false',
    });
  }

  /** Place a call. Success is both HTTP 2xx and `status: "success"` in the body.
   *  'webrtc' is only ever backend-hosted — see webrtcBase. */
  async startCall(channel: string, body: any): Promise<any> {
    const base = channel === 'webrtc' ? this.webrtcBase : this.apiBase;
    const res = await fetch(this.apiUrl(ENDPOINTS.startCall(channel), {}, base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out.status !== 'success') {
      this.checkUnauthorized(res);
      const detail = out.detail ? ` — ${JSON.stringify(out.detail)}` : '';
      throw new Error((out.error || `HTTP ${res.status}`) + detail);
    }
    return out;
  }

  // ── WebSocket & file URLs ──────────────────────────────────────────────────

  /**
   * The audio stream's WebSocket URL.
   *
   * Derived from webrtcBase so the socket follows the WebRTC host rather than the
   * page host — with an absolute webrtcBase those are different origins. WebSocket
   * upgrades are exempt from CORS, so no extra backend allowance is needed.
   */
  streamUrl(opts: {
    agent: string;
    provider: string;
    voice?: string;
    context?: Record<string, string>;
    /** Console-only override, native bridge only — omitted uses whatever the
     *  agent is configured for (today's exact behaviour). See webrtc.py's
     *  /stream `model` param; raw passthrough, no translation on either end. */
    model?: string;
    /** Silero VAD on/off for this call. Defaults true (today's behaviour);
     *  only sent when off, since "on" is the backend's own default too. */
    silero?: boolean;
  }): string {
    const url = new URL(ENDPOINTS.webrtc.stream, this.webrtcBase || window.location.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('token', this.auth.accessToken());
    url.searchParams.set('agent', opts.agent);
    url.searchParams.set('provider', opts.provider);
    if (opts.voice) url.searchParams.set('voice', opts.voice);
    // Per-call input values as JSON. Omitted when empty so the backend falls back
    // to the agent's samples rather than being handed an empty context.
    if (opts.context && Object.keys(opts.context).length) {
      url.searchParams.set('context', JSON.stringify(opts.context));
    }
    if (opts.model) url.searchParams.set('model', opts.model);
    if (opts.silero === false) url.searchParams.set('vad', 'off');
    return url.toString();
  }

  recordingUrls(streamSid: string) {
    return {
      audio: this.apiUrl(ENDPOINTS.webrtc.recording(streamSid), {}, this.webrtcBase),
      download: this.apiUrl(
        ENDPOINTS.webrtc.recording(streamSid),
        { download: '1' },
        this.webrtcBase,
      ),
      status: this.apiUrl(ENDPOINTS.webrtc.recordingStatus(streamSid), {}, this.webrtcBase),
    };
  }

  /**
   * The call log as a spreadsheet, under whatever filters are on screen.
   *
   * Takes the same params object the `calls()` list does, so the download and
   * the table are driven by one value and cannot disagree about what was asked
   * for.
   */
  callsReportUrl(params: Record<string, string> = {}): string {
    return this.apiUrl(ENDPOINTS.callsReport, params);
  }

  /** A campaign's transcripts and recordings as one zip. */
  campaignExportUrl(id: string, include = 'transcripts,audio'): string {
    return this.apiUrl(ENDPOINTS.campaigns.exportZip(id), { include });
  }

  campaignTemplateUrl(id: string): string {
    return this.apiUrl(ENDPOINTS.campaigns.template(id));
  }
  async campaignTemplate(id: string): Promise<Blob> {
    const r = await fetch(this.campaignTemplateUrl(id));
    if (!r.ok) { this.checkUnauthorized(r); throw new Error(`HTTP ${r.status}`); }
    return r.blob();
  }
  async agentTemplate(key: string): Promise<Blob> {
    const r = await fetch(this.agentTemplateUrl(key));
    if (!r.ok) { this.checkUnauthorized(r); throw new Error(`HTTP ${r.status}`); }
    return r.blob();
  }
  stopLiveCall(): Promise<any> {
    return this.sendJSON('/api/live/stop', 'POST', {}, {}, this.webrtcBase);
  }
  campaignResultsUrl(id: string, view: 'raw' | 'converted' = 'converted', sheet?: string): string {
    return this.apiUrl(ENDPOINTS.campaigns.resultsXlsx(id), { view, ...(sheet ? { sheet } : {}) });
  }
  async campaignResults(id: string, view: 'raw' | 'converted' = 'converted', sheet?: string): Promise<Blob> {
    const r = await fetch(this.campaignResultsUrl(id, view, sheet));
    if (!r.ok) { this.checkUnauthorized(r); throw new Error(`HTTP ${r.status}`); }
    return r.blob();
  }
  campaignOutputPreview(id: string): Promise<any> {
    return this.getJSON(`/api/campaigns/${encodeURIComponent(id)}/output-preview`);
  }
  /** Plain text transcript of one call, as a file. */
  callTranscriptUrl(id: string): string {
    return this.apiUrl(ENDPOINTS.callTranscript(id));
  }
  campaignResponsesUrl(id: string): string {
    return this.apiUrl(ENDPOINTS.campaigns.responsesXlsx(id));
  }
  /** One of the example files the AI builder offers when someone has none at hand. */
  builderSampleUrl(name: string): string { return this.apiUrl(ENDPOINTS.builder.sample(name)); }

  agentTemplateUrl(key: string): string {
    return this.apiUrl(ENDPOINTS.agents.template(key));
  }
}
