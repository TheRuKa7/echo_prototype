import { Component, HostListener, OnInit, computed, inject, signal } from '@angular/core';
import { NeedDirective } from '../../components/shared-screens/preview';
import { EchoLoaderComponent, EchoMarkComponent } from '../../components/echo-mark/echo-mark.component';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../services/api.service';
import { AuthService } from '../../services/auth.service';
import { IconComponent } from '../../components/icon/icon.component';
import { HintComponent } from '../../components/hint/hint.component';
import { ConfirmComponent } from '../../components/confirm/confirm.component';
import { fmtAgo } from '../../utils/format';

interface SyncPlatformOption { platform_key: string; label: string; }

/** One row: the list API's fields plus the route (from /webrtc/agents) and usage (from campaigns). */
interface AgentRow {
  key: string;
  label: string;
  description?: string;
  models?: string[];
  input_count: number;
  output_count: number;
  primary_id_key?: string;
  synced_platform?: string | null;
  sync_status?: string | null;
  sync_last_error?: string | null;
  synced_at?: string | null;
  updated_at?: string | null;
  updated_by?: string | null;
  created_at?: string | null;
  ozonetel_campaign: string;
  used_by: number;
}

type SyncState = { label: string; cls: string; title: string };

@Component({
  selector: 'app-agents',
  standalone: true,
  imports: [NeedDirective, EchoLoaderComponent, EchoMarkComponent, FormsModule, IconComponent, ConfirmComponent, HintComponent],
  template: `
    <div class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">Agents</h1>
        </div>
        <div class="page-actions">
          <button need="agents:create" class="btn btn-primary" (click)="openNew()"><app-icon name="plus" [size]="14"></app-icon> New agent</button>
        </div>
      </div>

      @if (!storage()) {
        <div class="note bad">Agents cannot be created or edited right now because the database is not reachable. Calls still run.</div>
      }
      @if (error()) { <div class="note bad">{{ error() }}</div> }

      <div class="card">
        <div class="card-head" style="gap:10px; flex-wrap:wrap">
          <input class="input" style="max-width:240px; min-height:30px" [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="Search agents…" aria-label="Search agents" />
          <div class="seg" role="group" aria-label="Filter agents">
            <button type="button" [class.on]="!archived() && filter() === 'all'" (click)="archived.set(false); filter.set('all'); load()">All</button>
            <button type="button" [class.on]="!archived() && filter() === 'used'" (click)="archived.set(false); filter.set('used'); load()">Used ({{ usedCount() }})</button>
            <button type="button" [class.on]="!archived() && filter() === 'unrouted'" (click)="archived.set(false); filter.set('unrouted'); load()">No line ({{ unroutedCount() }})</button>
            <button type="button" [class.on]="archived()" (click)="archived.set(true); load()">Archived</button>
          </div>
        </div>

        @if (loading()) {
          <app-echo-loader label="Loading agents"></app-echo-loader>
        } @else if (rows().length === 0) {
          <div class="empty">
            <app-echo-mark mode="intro" [size]="48"></app-echo-mark>
            <div class="empty-title">{{ archived() ? 'No archived agents' : 'No agents in ' + orgName() + ' yet' }}</div>
            <div class="empty-sub">{{ archived() ? 'Archived agents appear here so you can restore them.' : 'Create an agent here or switch workspace in the left sidebar.' }}</div>
            @if (!archived()) { <button need="agents:create" class="btn btn-primary" style="margin-top: 12px" (click)="openNew()">New agent</button> }
          </div>
        } @else if (shown().length === 0) {
          <div class="card-body row-sub">No agents match.</div>
        } @else {
          <div class="scroll-x ag-list">
            <div class="grid-head" [style.grid-template-columns]="cols">
              <span>Agent</span><span>Data</span><span></span>
            </div>
            @for (a of shown(); track a.key) {
              <div class="grid-row clickable" tabindex="0" role="button" [style.grid-template-columns]="cols" (click)="open(a.key)" (keydown.enter)="open(a.key)" (keydown.space)="$event.preventDefault(); open(a.key)">
                <span class="ag-c-main">
                  <div class="ag-top">
                    <span class="row-title ag-name" [title]="a.label">{{ a.label }}</span>
                    @if (!a.ozonetel_campaign) {
                      <span class="tag warn ag-tag">No line</span>
                    } @else if (a.used_by > 0) {
                      <span class="tag ok ag-tag">{{ a.used_by }} {{ a.used_by === 1 ? 'campaign' : 'campaigns' }}</span>
                    }
                  </div>
                  <div class="ag-desc" [class.empty]="!a.description" [title]="a.description || ''">{{ a.description || 'No description added' }}</div>
                </span>
                <span class="ag-c-data" [title]="a.input_count + ' inputs, ' + a.output_count + ' outputs'">{{ a.input_count }} in · {{ a.output_count }} out</span>
                <span class="ag-c-actions" (click)="$event.stopPropagation()">
                  <button type="button" class="btn btn-sm btn-ghost ag-test-btn" (click)="testCall(a.key)" title="Open in Call console">
                    <app-icon name="phone" [size]="13"></app-icon> Test
                  </button>
                  <span class="row-menu ag-c-menu">
                    <button type="button" class="btn-icon" (click)="toggleMenu(a.key, $event)" [attr.aria-expanded]="menuFor() === a.key" aria-haspopup="menu" [attr.aria-label]="'Actions for ' + a.label" title="Actions">
                      <app-icon name="moreVertical" [size]="15"></app-icon>
                    </button>
                    @if (menuFor() === a.key) {
                      <div class="row-menu-list floating" role="menu" [style.top.px]="menuPos().top" [style.left.px]="menuPos().left">
                        <button type="button" role="menuitem" (click)="open(a.key)"><app-icon name="fileText" [size]="13"></app-icon> Open</button>
                        <button type="button" role="menuitem" (click)="testCall(a.key)"><app-icon name="phone" [size]="13"></app-icon> Test call</button>
                        <button need="agents:create" type="button" role="menuitem" (click)="startClone(a)"><app-icon name="copy" [size]="13"></app-icon> Clone</button>
                        @if (a.synced_platform) {
                          <button need="agents:edit" type="button" role="menuitem" (click)="syncNow(a)" [disabled]="syncing() === a.key"><app-icon name="refresh" [size]="13"></app-icon> Send to {{ platformLabel(a.synced_platform) }} now</button>
                        }
                        <hr />
                        @if (archived()) {
                          <button need="agents:edit" type="button" role="menuitem" (click)="restore(a)"><app-icon name="archive" [size]="13"></app-icon> Restore</button>
                        } @else {
                          <button need="agents:delete" type="button" role="menuitem" (click)="askDelete(a)"><app-icon name="archive" [size]="13"></app-icon> Archive</button>
                        }
                      </div>
                    }
                  </span>
                </span>
              </div>
            }
          </div>
        }
      </div>
    </div>

    @if (creating()) {
      <div class="modal-backdrop" (click)="creating.set(false)">
        <form class="modal" role="dialog" aria-modal="true" aria-label="New agent" style="max-width: 520px" (click)="$event.stopPropagation()" (ngSubmit)="create()">
          <div class="modal-head">
            <div class="modal-title">{{ copyFrom() ? 'Clone agent' : 'New agent' }}</div>
            <button type="button" class="btn-icon" aria-label="Close" (click)="creating.set(false)"><app-icon name="close" [size]="16"></app-icon></button>
          </div>
          <div class="modal-body" style="padding: 16px 18px; display: grid; gap: 12px">
            <label class="field">
              <span class="field-label">Name</span>
              <input class="input" [ngModel]="label()" (ngModelChange)="label.set($event)" name="label" placeholder="Payment follow-up" autofocus />
            </label>
            <label class="field">
              <span class="field-label">Start from</span>
              <select class="select" [ngModel]="copyFrom()" (ngModelChange)="copyFrom.set($event)" name="copyFrom">
                <option value="">Blank agent</option>
                @for (a of rows(); track a.key) { <option [value]="a.key">Copy of {{ a.label }}</option> }
              </select>
              @if (copyFrom()) { <span class="hint" style="margin: 2px 0 0">Copies the prompt and call data. You can change everything next.</span> }
            </label>
            <label class="field">
              <span class="field-label">Calling flow <app-hint text="Only flows turned on in Settings, Telephony are listed."></app-hint></span>
              <select class="select" [ngModel]="oznCampaign()" (ngModelChange)="oznCampaign.set($event)" name="oznCampaign">
                <option value="">{{ oznCampaigns().length ? 'Choose later' : 'No flows turned on in Settings' }}</option>
                @for (c of oznCampaigns(); track c.name) { <option [value]="c.name">{{ c.name }}{{ c.provider_label ? ' · ' + c.provider_label : '' }}</option> }
              </select>
            </label>
            <label class="field">
              <span class="field-label">What it is for <span style="color: var(--ds-text-placeholder)">· optional</span></span>
              <input class="input" [ngModel]="description()" (ngModelChange)="description.set($event)" name="description" placeholder="Reminds suppliers about pending purchase orders" />
            </label>
            @if (createError()) { <div class="note bad" role="alert" style="margin: 0">{{ createError() }}</div> }
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" (click)="creating.set(false)">Cancel</button>
            <button class="btn btn-primary" [disabled]="busy() || !label().trim()">{{ busy() ? 'Creating…' : (copyFrom() ? 'Clone and open' : 'Create and open') }}</button>
          </div>
        </form>
      </div>
    }

    @if (deleting(); as d) {
      <app-confirm
        [title]="'Archive ' + d.label + '?'"
        [body]="d.used_by ? 'It is used by ' + d.used_by + ' campaign' + (d.used_by === 1 ? '' : 's') + '. Their calls and results stay, but no new calls can use this agent until it is restored.' : 'It leaves this list. Its prompt, call data and answers are kept, and you can restore it from Archived.'"
        confirmLabel="Archive agent" [danger]="false" [busy]="busy()"
        (confirm)="confirmDelete()" (cancel)="deleting.set(null)"></app-confirm>
    }

    @if (toast()) { <div class="toast" role="status">{{ toast() }}</div> }
  `,
  styles: [`
    .ag-list .grid-head, .ag-list .grid-row { align-items: center; gap: 12px; }
    .ag-list .grid-row { padding: 10px 16px; }
    .ag-c-main { display: grid; gap: 2px; min-width: 0; }
    .ag-top { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .ag-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ag-tag { font-size: 11px; flex: none; }
    .ag-desc { font-size: 12.5px; line-height: 1.35; color: var(--ds-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ag-desc.empty { color: var(--ds-text-disabled); font-style: italic; }
    .ag-c-data { font-size: 12px; color: var(--ds-text-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .ag-c-actions { display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px; }
    @media (max-width: 760px) {
      .ag-list { overflow-x: visible; }
      .ag-list .grid-head { display: none !important; }
      .ag-list .grid-row {
        grid-template-columns: minmax(0, 1fr) auto !important;
        gap: 4px 8px;
        padding: 10px 14px;
        align-items: start;
      }
      .ag-c-main { grid-column: 1; }
      .ag-c-actions { grid-column: 2; grid-row: 1; }
      .ag-c-data { grid-column: 1 / -1; font-size: 11.5px; }
      .ag-test-btn { padding: 0 7px; font-size: 11.5px; min-height: 26px; }
    }
  `],
})
export class AgentsComponent implements OnInit {
  private api = inject(ApiService);
  private auth = inject(AuthService);
  private router = inject(Router);

  cols = 'minmax(0, 1fr) 100px 110px';

  rows = signal<AgentRow[]>([]);
  orgName = computed(() => this.auth.currentMembership()?.org_name || 'this workspace');
  storage = signal(true);
  loading = signal(true);
  error = signal('');
  syncPlatforms = signal<(SyncPlatformOption & { connected?: boolean })[]>([]);
  q = signal('');
  filter = signal<'all' | 'used' | 'unrouted'>('all');
  /** Showing archived agents instead of the live list. */
  archived = signal(false);
  async restore(a: AgentRow): Promise<void> {
    this.menuFor.set(null);
    try { await this.api.restoreAgent(a.key); this.rows.update((l) => l.filter((r) => r.key !== a.key)); this.say(`${a.label} restored.`); } catch (e: any) { this.error.set(e.message); }
  }
  menuFor = signal<string | null>(null);
  syncing = signal<string | null>(null);
  toast = signal('');
  private toastTimer: any = null;

  creating = signal(false);
  label = signal('');
  description = signal('');
  copyFrom = signal('');
  oznCampaign = signal('');
  oznCampaigns = signal<any[]>([]);
  createError = signal('');
  busy = signal(false);
  deleting = signal<AgentRow | null>(null);

  usedCount = computed(() => this.rows().filter((a) => a.used_by > 0).length);
  unroutedCount = computed(() => this.rows().filter((a) => !a.ozonetel_campaign).length);
  shown = computed(() => {
    const term = this.q().trim().toLowerCase();
    return this.rows()
      .filter((a) => this.filter() === 'all' || (this.filter() === 'used' ? a.used_by > 0 : !a.ozonetel_campaign))
      .filter((a) => !term || [a.label, a.key, a.description, a.ozonetel_campaign].some((v) => (v || '').toLowerCase().includes(term)))
      .sort((a, b) => (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || ''));
  });

  ago = fmtAgo;

  ngOnInit(): void {
    this.load();
    this.api.ozonetelCampaigns(true).then((r) => this.oznCampaigns.set(r.campaigns || [])).catch(() => this.oznCampaigns.set([]));
    const orgId = this.auth.currentOrgId();
    if (orgId) this.api.orgSyncPlatforms(orgId).then((p) => this.syncPlatforms.set(p || [])).catch(() => this.syncPlatforms.set([]));
  }

  @HostListener('document:click') closeMenu(): void { this.menuFor.set(null); }
  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.menuFor()) { this.menuFor.set(null); return; }
    if (this.creating()) this.creating.set(false);
  }
  /** The menu is placed on the page, not inside the scrolling table, so it is never cut off; scrolling closes it. */
  @HostListener('window:resize') @HostListener('document:wheel') @HostListener('document:touchmove') onMove(): void { if (this.menuFor()) this.menuFor.set(null); }
  menuPos = signal({ top: 0, left: 0 });

  async load(): Promise<void> {
    try {
      const [list, tester, camps] = await Promise.all([
        this.api.agentList(this.archived()),
        this.api.agents().catch(() => []),
        this.api.campaigns().catch(() => ({ campaigns: [] })),
      ]);
      const route = new Map<string, any>((tester || []).map((a: any) => [a.key, a]));
      const used = new Map<string, number>();
      for (const c of camps.campaigns || []) used.set(c.agent, (used.get(c.agent) || 0) + 1);
      this.rows.set((list.agents || []).map((a: any) => ({
        ...a,
        description: a.description ?? '',
        ozonetel_campaign: a.ozonetel_campaign ?? route.get(a.key)?.ozonetel_campaign ?? '',
        used_by: used.get(a.key) || 0,
      })));
      this.storage.set(list.storage_connected !== false);
      this.error.set('');
    } catch (e: any) {
      this.error.set(e.message);
    } finally {
      this.loading.set(false);
    }
  }

  /** In sync unless the agent changed after its last push. Older backends send no
   * dates; then "synced" is taken at its word. */
  platformLabel(k: string | null | undefined): string { return this.syncPlatforms().find((p) => p.platform_key === k)?.label || k || ''; }
  syncState(a: AgentRow): SyncState {
    const platform = this.platformLabel(a.synced_platform) || 'Clarix';
    if (!a.synced_platform) return { label: 'Nowhere', cls: 'muted', title: 'Results stay in Echo. Pick a destination in the agent settings.' };
    if (a.sync_status === 'failed') return { label: 'Failed', cls: 'bad', title: a.sync_last_error || 'The last sync failed. Use Sync now to try again.' };
    if (a.sync_status === 'pending') return { label: 'Syncing', cls: 'info', title: `Sending to ${platform}` };
    if (a.synced_at && a.updated_at && a.updated_at > a.synced_at) return { label: `${platform}: changes waiting`, cls: 'warn', title: `Edited after the last sync to ${platform}` };
    return { label: platform, cls: 'ok', title: a.synced_at ? `Last synced ${fmtAgo(a.synced_at)}` : `Synced with ${platform}` };
  }

  toggleMenu(key: string, e?: Event): void {
    const r = (e?.currentTarget as HTMLElement | undefined)?.getBoundingClientRect();
    if (r) {
      const W = 200, H = 220;
      const top = r.bottom + H + 8 > window.innerHeight ? Math.max(8, r.top - H - 4) : r.bottom + 4;
      this.menuPos.set({ top, left: Math.max(8, Math.min(r.right - W, window.innerWidth - W - 8)) });
    }
    this.menuFor.set(this.menuFor() === key ? null : key);
  }
  open(key: string): void { this.router.navigate(['/agents', key]); }
  testCall(key: string): void { this.router.navigate(['/console'], { queryParams: { agent: key } }); }

  openNew(): void { this.label.set(''); this.description.set(''); this.copyFrom.set(''); this.oznCampaign.set(''); this.createError.set(''); this.creating.set(true); }

  startClone(a: AgentRow): void {
    this.menuFor.set(null);
    this.label.set(`${a.label} (copy)`); this.description.set(a.description || ''); this.copyFrom.set(a.key);
    this.oznCampaign.set(a.ozonetel_campaign || ''); this.createError.set('');
    this.creating.set(true);
  }

  async create(): Promise<void> {
    const l = this.label().trim();
    if (!l) return;
    this.busy.set(true); this.createError.set('');
    try {
      const out = await this.api.createAgent({
        label: l,
        description: this.description().trim(),
        copy_from: this.copyFrom() || undefined,
        ozonetel_campaign: this.oznCampaign(),
        ozonetel_type: this.oznCampaigns().find((c) => c.name === this.oznCampaign())?.type || '',
      });
      this.router.navigate(['/agents', out.agent.key]);
    } catch (err: any) {
      this.createError.set(err.message);
    } finally {
      this.busy.set(false);
    }
  }

  async syncNow(a: AgentRow): Promise<void> {
    const platform = this.syncPlatforms().find((p) => p.platform_key === a.synced_platform);
    if (!platform) return;
    this.menuFor.set(null); this.syncing.set(a.key);
    try {
      await this.api.syncAgent(a.key, platform.platform_key);
      this.rows.update((l) => l.map((r) => (r.key === a.key ? { ...r, synced_platform: platform.platform_key, sync_status: 'pending', sync_last_error: null } : r)));
      this.say(`Sending ${a.label} to ${platform.label}…`);
      setTimeout(() => this.load(), 2500);
    } catch (e: any) {
      this.say(/409/.test(e.message) || /already/i.test(e.message) ? `${a.label} is already in sync.` : `Sync failed: ${e.message}`);
    } finally {
      this.syncing.set(null);
    }
  }

  /** Change where an agent's results go, straight from the list. */
  async setDestination(a: AgentRow, type: string): Promise<void> {
    try {
      await this.api.updateAgent(a.key, { sync_target: { type, url: '' } });
      this.rows.update((l) => l.map((r) => (r.key === a.key ? { ...r, synced_platform: type === 'none' ? null : type, sync_status: type === 'none' ? null : 'pending' } : r)));
      this.say(type === 'none' ? `${a.label}: results stay in Echo.` : `${a.label}: results go to ${this.platformLabel(type)}.`);
      setTimeout(() => this.load(), 1200);
    } catch (e: any) { this.say(`Could not change it: ${e.message}`); }
  }

  askDelete(a: AgentRow): void { this.menuFor.set(null); this.deleting.set(a); }

  async confirmDelete(): Promise<void> {
    const a = this.deleting();
    if (!a) return;
    this.busy.set(true);
    try {
      const out = await this.api.deleteAgent(a.key);
      this.rows.update((l) => l.filter((r) => r.key !== a.key));
      this.say(`${a.label} archived. Restore it from Archived.` + (out?.note ? ' ' + out.note : ''));
      this.deleting.set(null);
    } catch (e: any) {
      this.error.set(e.message);
      this.deleting.set(null);
    } finally {
      this.busy.set(false);
    }
  }

  private say(msg: string): void {
    this.toast.set(msg);
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toast.set(''), 3200);
  }
}
