import { Component, inject, computed, signal, effect, OnInit, OnDestroy } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet, Router, NavigationEnd } from '@angular/router';
import { RoadmapBarComponent } from '../roadmap-bar/roadmap-bar.component';
import { IconComponent } from '../icon/icon.component';
import { HealthService } from '../../services/health.service';
import { AuthService } from '../../services/auth.service';
import { ApiService } from '../../services/api.service';
import { fmtNum, fmtSecs } from '../../utils/format';
import { setNoReplyUnder } from '../../utils/status';
import { installDialogKeys } from '../../core/a11y/dialog-keys';
import { PreviewBarComponent, PreviewBlockedComponent, previewAs, previewCan, previewMe, roleCan } from '../shared-screens/shared-screens';
import { setPreviewAs } from '../shared-screens/preview';

const NAV = [
  { to: '/overview', icon: 'overview', label: 'Overview', need: 'dashboard:view' },
  { to: '/metrics', icon: 'barChart', label: 'Metrics', need: 'dashboard:view' },
  { to: '/console', icon: 'mic', label: 'Call console', runOnly: true, need: 'calls:view' },
  { to: '/calls', icon: 'phone', label: 'Call logs', need: 'calls:view' },
  // platform_admin OR agent_admin server-side (AgentAdminGuard); hidden here
  // for everyone else purely so the link isn't a dead end — see
  // ShellComponent.nav. Org Admin/Campaign Manager still pick an agent when
  // creating a campaign, via voxlix-backend's /webrtc/agents — a separate,
  // unrestricted listing endpoint, untouched by this.
  { to: '/agents', icon: 'bot', label: 'Agents', agentAdminOnly: true, need: 'agents:view' },
  { to: '/campaigns', icon: 'megaphone', label: 'Campaigns', need: 'campaigns:view' },
  { to: '/follow-ups', icon: 'userCheck', label: 'Action needed', need: 'actions:view' },
  // org_admin-only server-side (RolesGuard); hidden here for everyone else
  // purely so the link isn't a dead end — see ShellComponent.nav.
  { to: '/team', icon: 'user', label: 'Team', orgAdminOnly: true, need: 'people:view' },
  { to: '/settings', icon: 'settings', label: 'Settings', orgAdminOnly: true, need: 'settings:view' },
] as { to: string; icon: string; label: string; agentAdminOnly?: boolean; orgAdminOnly?: boolean; runOnly?: boolean; need: string }[];
// While previewing someone (Team and access), a page their roles do not reach shows a notice instead.
const PAGE_NEED: [RegExp, string, string][] = [
  [/^\/overview/, 'dashboard:view', 'Overview'], [/^\/metrics/, 'dashboard:view', 'Metrics'], [/^\/console/, 'calls:view', 'Call console'], [/^\/calls/, 'calls:view', 'Call logs'],
  [/^\/agents\/new/, 'agents:create', 'New agent'], [/^\/agents/, 'agents:view', 'Agents'],
  [/^\/playground/, 'agents:view', 'Agent playground'], [/^\/campaigns\/new/, 'campaigns:create', 'New campaign'], [/^\/campaigns/, 'campaigns:view', 'Campaigns'],
  [/^\/follow-ups/, 'actions:view', 'Action needed'], [/^\/suppliers/, 'calls:view', 'Supplier'], [/^\/team/, 'people:view', 'Team'],
  [/^\/settings/, 'settings:view', 'Settings'],
];

@Component({
  selector: 'app-shell',
  standalone: true,
  imports: [RoadmapBarComponent, RouterLink, RouterLinkActive, RouterOutlet, IconComponent, PreviewBarComponent, PreviewBlockedComponent],
  host: { '(window:keydown.escape)': 'onEscape($event)' },
  template: `
    <div class="shell" [class.sb-pinned]="pinned()">
      <a class="skip-link" href="#main-content">Skip to main content</a>
      <!-- Phones: a slim top bar; the menu button opens the same side bar as a drawer. -->
      <header class="topbar">
        <button type="button" class="btn-icon" (click)="drawer.set(!drawer())" [attr.aria-expanded]="drawer()" aria-label="Menu"><app-icon [name]="drawer() ? 'close' : 'menu'" [size]="18"></app-icon></button>
        <div class="tb-brand"><span class="sb-mark"><app-icon name="echo" [size]="16"></app-icon></span><b>Echo</b></div>
        <span style="flex: 1"></span>
        <span class="tb-org mono">{{ currentOrgName() }}</span>
      </header>
      @if (drawer()) { <div class="sb-scrim" (click)="drawer.set(false)" aria-hidden="true"></div> }

      <!-- Side bar: icons only when closed; opens on hover or focus; the handle in the middle pins or closes it. -->
      <aside class="sb" [class.open]="isOpen()" [class.drawer]="drawer()" (mouseenter)="hoverIn()" (mouseleave)="hoverOut()" (focusin)="hoverIn()" (focusout)="onFocusOut($event)" (click)="closeOnLink($event)" aria-label="Main">
        <div class="sb-top">
          <a routerLink="/overview" class="sb-brand" aria-label="Echo home">
            <span class="sb-mark"><app-icon name="echo" [size]="18"></app-icon></span>
            <span class="sb-txt"><b>Echo</b><small>by Vanik</small></span>
          </a>
          <button type="button" class="btn-icon sb-close" (click)="drawer.set(false)" aria-label="Close menu"><app-icon name="close" [size]="16"></app-icon></button>
        </div>

        <nav class="sb-nav">
          @for (g of groups(); track g.label) {
            <div class="sb-group"><span class="sb-txt">{{ g.label }}</span></div>
            @for (n of g.items; track n.to) {
              <a [routerLink]="n.to" routerLinkActive="active" ariaCurrentWhenActive="page" class="sb-link" [attr.title]="isOpen() ? null : n.label">
                <span class="sb-ico"><app-icon [name]="n.icon" [size]="18"></app-icon></span>
                <span class="sb-txt">{{ n.label }}</span>
                @if (n.to === '/console' && activeCalls() > 0) { <span class="sb-live" title="Live calls"><span class="sr-only">Live calls active</span></span> }
                @if (n.to === '/follow-ups' && followCount() > 0 && !previewMe()?.previewing) { <span class="sb-count sb-txt" [title]="followCount() + ' open'">{{ followCount() }}</span><span class="sb-dot" aria-hidden="true"></span> }
              </a>
            }
          }
        </nav>

        <div class="sb-today sb-txt">
          <span class="sb-k">Today</span>
          <span class="sb-row"><span>Calls</span><b class="mono">{{ fmtNum(today()?.total_calls ?? 0) }}</b></span>
          <span class="sb-row"><span>Talk time</span><b class="mono">{{ fmtSecs(today()?.funnel?.talk_seconds ?? 0) }}</b></span>
          @if (minutesLeft() !== null) {
            <a [routerLink]="['/settings']" [queryParams]="{ tab: 'billing' }" class="sb-row" style="text-decoration:none; margin-top:4px; padding-top:4px; border-top:1px solid var(--ds-border)"
              [style.color]="minutesLeft() === 0 ? 'var(--ds-danger-fg)' : minutesLow() ? 'var(--ds-warning-fg)' : 'inherit'" title="Open Billing & Minutes">
              <span>Minutes left</span><b class="mono">{{ fmtNum(minutesLeft()!) }}m</b>
            </a>
          }
        </div>

        <div class="sb-foot">
          @if ((auth.me()?.memberships?.length || 0) > 1) {
            <label class="sb-org sb-txt">
              <span class="sb-k">Workspace</span>
              <select (change)="switchOrg($any($event.target).value, $any($event.target))" aria-label="Workspace">
                @for (m of auth.me()!.memberships; track m.org_id) { <option [value]="m.org_id" [selected]="m.org_id === auth.currentOrgId()">{{ m.org_name }}</option> }
              </select>
            </label>
          } @else if (currentOrgName()) {
            <div class="sb-org sb-txt"><span class="sb-k">Workspace · {{ currentOrgName() }}</span></div>
          }
          <div class="sb-me">
            <span class="sb-avatar" [title]="auth.me()?.email || ''">{{ initials() }}</span>
            <span class="sb-txt sb-who"><b>{{ auth.me()?.display_name || (auth.me()?.email || '').split('@')[0] || 'Account' }}</b><small [title]="auth.me()?.email || ''">{{ auth.me()?.email || '' }}</small></span>
            <button type="button" class="sb-theme sb-txt" (click)="cycleTheme()" [title]="'Theme: ' + themeLabel()" [attr.aria-label]="'Theme: ' + themeLabel()"><app-icon [name]="themeIcon()" [size]="16"></app-icon></button>
            <button type="button" class="sb-out sb-txt" (click)="signOut()" title="Sign out" aria-label="Sign out"><app-icon name="signout" [size]="16"></app-icon></button>
          </div>
        </div>

        <!-- Quick open and close, halfway down the edge. -->
        <button type="button" class="sb-handle" (click)="toggle($event)" [attr.aria-label]="pinned() ? 'Unpin sidebar' : 'Pin sidebar open'" [title]="pinned() ? 'Unpin sidebar' : 'Pin sidebar open'">
          <app-icon [name]="pinned() ? 'chevronLeft' : 'chevronRight'" [size]="14" [strokeWidth]="2"></app-icon>
        </button>
      </aside>

      <main id="main-content" class="main" tabindex="-1">
        <app-preview-bar [load]="loadPreview"></app-preview-bar>
        <app-roadmap-bar></app-roadmap-bar>
        @if (previewAs() && !previewMe()) { } @else if (blockedPage(); as page) { <app-preview-blocked [page]="page"></app-preview-blocked> } @else { <router-outlet></router-outlet> }
      </main>
    </div>
  `,
})
export class ShellComponent implements OnInit, OnDestroy {
  private healthService = inject(HealthService);
  private api = inject(ApiService);
  auth = inject(AuthService);
  private router = inject(Router);
  nav = NAV;
  fmtNum = fmtNum;
  fmtSecs = fmtSecs;
  healthData = this.healthService.health;
  today = this.healthService.todayMetrics;
  activeCalls = computed(() => this.today()?.active_calls || 0);
  /** Open follow ups, shown on the side bar so nobody has to go and look. */
  followCount = signal(0);
  minutesLeft = signal<number | null>(null);
  minutesLow = signal(false);
  private followTimer: any = null;
  private stopDialogKeys?: () => void;
  private routerSub?: { unsubscribe(): void };
  private async loadMinutes(): Promise<void> {
    const org = this.auth.currentOrgId();
    if (!org) return;
    try {
      const cr = await this.api.credits(org);
      if (cr && cr.minutes_remaining !== undefined) {
        this.minutesLeft.set(Number(cr.minutes_remaining));
        this.minutesLow.set(!!cr.low);
      }
    } catch { /* ignore if unavailable */ }
  }
  private readonly onCreditsChanged = (): void => { void this.loadMinutes(); };
  private async loadFollowCount(): Promise<void> {
    try {
      const r = await this.api.actionNeeded({ lane: 'you', group: 'all', kind: 'all', owner: 'all', q: '' });
      this.followCount.set(r?.counts?.you ?? 0);
    } catch {
      try { this.followCount.set((await this.api.followUps('open')).counts?.open || 0); } catch { /* the page shows the error */ }
    }
  }
  private readonly onFollowupsChanged = (): void => { void this.loadFollowCount(); };
  currentOrgName = computed(() => this.auth.currentMembership()?.org_name || '');
  isOrgAdmin = computed(
    () => this.auth.me()?.platform_admin || this.auth.currentMembership()?.role === 'org_admin',
  );
  isPlatformAdmin = computed(() => !!this.auth.me()?.platform_admin);
  isAgentAdmin = computed(() => this.auth.canAdmin() || !!this.auth.me()?.agent_admin);
  visibleNav = computed(() =>
    this.nav.filter(
      (n) => (!n.orgAdminOnly || this.isOrgAdmin()) && (!n.agentAdminOnly || this.isAgentAdmin()) && (!n.runOnly || this.auth.canRun()) && previewCan(n.need),
    ),
  );

  /** ECH-26: users only look, campaign managers run campaigns, and only admins see agent setup, settings and telephony. */
  private readonly roleRule = effect(() => {
    const admin = this.auth.canAdmin();
    const agentAdm = !!this.auth.me()?.agent_admin;
    const run = this.auth.canRun();
    roleCan.set((need) => admin || need.split('|').some((alt) => {
      const [m, a = 'view'] = alt.split(':');
      if (m === 'agents') return agentAdm;
      if (['settings', 'people', 'telephony', 'data', 'billing', 'audit'].includes(m)) return false;
      return a === 'view' || a === 'export' || run;
    }));
  });
  protected readonly previewCan = previewCan;
  protected readonly previewMe = previewMe;
  protected readonly previewAs = previewAs;
  /** Preview as (Team and access): who the app is showing itself as. */
  loadPreview = () => this.api.accessMe();
  private url = signal(this.router.url);
  blockedPage = computed(() => {
    const me = previewMe(); if (!me?.previewing) return '';
    const hit = PAGE_NEED.find(([re]) => re.test(this.url())); if (!hit) return '';
    return me.blocked || !previewCan(hit[1]) ? hit[2] : '';
  });

  /** Pages grouped for the side bar; order is unchanged. */
  groups = computed(() => {
    const v = this.visibleNav();
    const WS = ['/team', '/settings'];
    const work = [
      ...v.filter((n) => !WS.includes(n.to)),
      ...(this.isAgentAdmin() && previewCan('agents:view') ? [{ to: '/playground', icon: 'sliders', label: 'Agent playground' }] : []),
    ];
    const ws = v.filter((n) => WS.includes(n.to));
    // Documentation is for everyone, at the end of the list.
    const help = [
      ...(previewCan('dashboard:view') ? [{ to: '/docs', icon: 'book', label: 'Documentation' }] : []),
    ];
    return [{ label: 'Work', items: work }, ...(ws.length ? [{ label: 'Workspace', items: ws }] : []), ...(help.length ? [{ label: 'Help', items: help }] : [])];
  });
  initials = computed(() => (this.auth.me()?.email || '?').slice(0, 2).toUpperCase());

  // Side bar: closed shows icons; hover or keyboard focus opens it over the page;
  // the handle pins it open (pushes the page) or closes it at once.
  pinned = signal(this.readPin());
  hovered = signal(false);
  drawer = signal(false);
  private suppress = false;
  private hoverTimer: any = null;
  isOpen = computed(() => this.pinned() || this.hovered() || this.drawer());
  hoverIn(): void {
    if (this.suppress || this.pinned()) return;
    clearTimeout(this.hoverTimer);
    this.hoverTimer = setTimeout(() => this.hovered.set(true), 90);
  }
  hoverOut(): void { clearTimeout(this.hoverTimer); this.hovered.set(false); this.suppress = false; }
  onFocusOut(e: FocusEvent): void { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) this.hoverOut(); }
  toggle(e: Event): void {
    e.stopPropagation();
    if (this.drawer()) { this.drawer.set(false); return; }
    if (this.pinned()) { this.setPin(false); this.hovered.set(false); this.suppress = true; } else { this.setPin(true); this.hovered.set(true); }
  }
  private setPin(v: boolean): void { this.pinned.set(v); try { localStorage.setItem('echo.sidebar.pinned', v ? '1' : '0'); } catch { /* private mode */ } }
  private readPin(): boolean { try { return localStorage.getItem('echo.sidebar.pinned') === '1'; } catch { return false; } }
  // Theme: follows the system until the user picks light or dark (remembered per browser).
  theme = signal<'system' | 'light' | 'dark'>(this.readTheme());
  themeIcon = computed(() => ({ system: 'monitor', light: 'sun', dark: 'moon' })[this.theme()]);
  themeLabel = computed(() => ({ system: 'same as system', light: 'light', dark: 'dark' })[this.theme()]);
  private media = window.matchMedia('(prefers-color-scheme: dark)');
  cycleTheme(): void {
    const next = ({ system: 'light', light: 'dark', dark: 'system' } as const)[this.theme()];
    this.theme.set(next);
    try { localStorage.setItem('echo.theme', next); } catch { /* private mode */ }
    this.applyTheme();
  }
  private readTheme(): 'system' | 'light' | 'dark' { try { return (localStorage.getItem('echo.theme') as any) || 'system'; } catch { return 'system'; } }
  private applyTheme = (): void => {
    const dark = this.theme() === 'dark' || (this.theme() === 'system' && this.media.matches);
    document.documentElement.dataset['theme'] = dark ? 'dark' : 'light';
  };
  /** On phones the drawer closes once a page is picked. */
  closeOnLink(e: Event): void { if ((e.target as HTMLElement).closest('a')) { this.drawer.set(false); this.hovered.set(false); } }

  onEscape(e?: Event): void {
    if (this.drawer()) {
      e?.preventDefault?.();
      this.drawer.set(false);
    }
  }

  private loadNoReplyCutOff(org: string): void {
    if (!org) return;
    this.api.orgSettings(org).then((st) => setNoReplyUnder(st?.telephony?.no_reply_under_seconds)).catch(() => undefined);
  }

  ngOnInit(): void {
    this.routerSub = this.router.events.subscribe((e) => { if (e instanceof NavigationEnd) this.url.set(e.urlAfterRedirects); });
    // Every dialog: focus moves in and stays, Esc closes, focus returns.
    this.stopDialogKeys = installDialogKeys('.modal, [role="dialog"]', '.modal-backdrop, .nm-backdrop');
    this.applyTheme();
    this.media.addEventListener('change', this.applyTheme);
    window.addEventListener('echo:followups-changed', this.onFollowupsChanged);
    window.addEventListener('echo:credits-changed', this.onCreditsChanged);
    this.loadFollowCount();
    this.loadMinutes();
    this.followTimer = setInterval(() => this.loadFollowCount(), 15000);
    // A page refresh restores accessToken/currentOrgId from localStorage but
    // not `me` (never persisted — it's re-fetched, not stored, so a role
    // change server-side is picked up on the next load rather than cached).
    if (this.auth.isAuthenticated() && !this.auth.me()) {
      this.api
        .me()
        .then((me) => {
          this.auth.setMe(me);
          if (!this.auth.currentOrgId() && me.memberships.length) {
            this.auth.setCurrentOrg(me.memberships[0].org_id);
            this.loadNoReplyCutOff(me.memberships[0].org_id);
          }
        })
        .catch(() => undefined);
    }
    // The No reply cut-off is a workspace setting; status hovers quote it.
    this.loadNoReplyCutOff(this.auth.currentOrgId());
  }

  ngOnDestroy(): void {
    clearInterval(this.followTimer);
    clearTimeout(this.hoverTimer);
    this.media.removeEventListener('change', this.applyTheme);
    window.removeEventListener('echo:followups-changed', this.onFollowupsChanged);
    window.removeEventListener('echo:credits-changed', this.onCreditsChanged);
    this.stopDialogKeys?.();
    this.routerSub?.unsubscribe();
  }

  /** Each workspace has its own agents, campaigns, telephony routes and team; keep top-level section when reloading. */
  switchOrg(orgId: string, sel?: HTMLSelectElement): void {
    if (!orgId || orgId === this.auth.currentOrgId()) return;
    setPreviewAs('');
    previewMe.set(null);
    const cur = this.router.url.split('?')[0];
    const section = cur.startsWith('/agents') ? '/agents'
      : cur.startsWith('/campaigns') ? '/campaigns'
      : cur.startsWith('/calls') ? '/calls'
      : cur.startsWith('/suppliers') ? '/follow-ups'
      : ['/overview', '/metrics', '/console', '/follow-ups', '/team', '/settings', '/docs', '/playground'].find((p) => cur.startsWith(p)) || '/overview';
    const commit = () => { this.auth.setCurrentOrg(orgId); window.location.reload(); };
    if (section === cur) { commit(); return; }
    this.router.navigateByUrl(section).then((ok) => {
      if (ok) { commit(); }
      else if (sel) { sel.value = this.auth.currentOrgId(); }
    });
  }

  signOut(): void {
    setPreviewAs('');
    previewMe.set(null);
    this.auth.signOut();
    this.router.navigate(['/login']);
  }
}
