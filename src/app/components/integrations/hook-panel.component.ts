import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService } from '../../services/api.service';
import { previewCan } from '../shared-screens/preview';
import { PANEL_CSS } from './integrations.css';
import { HookLogRow, HookSchedule, HookView } from './integrations.types';

interface Ask { title: string; body: string; actions: { label: string; cls: string; run: () => void }[] }

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const clock = (h: number, m: number) => `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;

/** Campaign hook: the agent's own address that another system sends contacts to. */
@Component({
  selector: 'app-hook-panel',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [PANEL_CSS + `
    .status { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; }
    .status .txt { flex: 1 1 220px; min-width: 0; }
    .status h3 + p { margin-top: 2px; }
    .subtabs { justify-self: start; }
    .n { margin-left: 4px; color: var(--ds-text-muted); font-weight: 500; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 10px; }
    .card-r { display: flex; gap: 10px; align-items: flex-start; padding: 12px; border: 1px solid var(--ds-border); border-radius: var(--ds-r-lg); cursor: pointer; }
    .card-r.on { border-color: var(--ds-accent); box-shadow: 0 0 0 2px var(--ds-accent-soft); }
    .card-r input { margin-top: 3px; accent-color: var(--ds-accent); }
    .card-r b { display: block; font-size: var(--ds-fs-sm, 13px); }
    .kv { display: grid; grid-template-columns: 44px minmax(0, 1fr) auto; align-items: center; gap: 8px; }
    .kv .mono { overflow-wrap: anywhere; }
    .try { position: sticky; bottom: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 -18px; padding: 10px 18px; background: var(--ds-surface-sunken); border-top: 1px dashed var(--ds-border); }
    .try .select { flex: 1 1 180px; max-width: 300px; }
    .pad { padding-bottom: 16px; }
    @media (max-width: 640px) { .try { flex-wrap: nowrap; } .try .tag { display: none; } .try .select { flex: 1 1 0; min-width: 0; } }
  `],
  template: `
    @if (view(); as v) {
      @if (!v.setup) {
        <div class="box">
          <h3>Start campaigns from your own system, without uploading a sheet</h3>
          <p class="muted">Your system sends contacts to this agent's own address. Echo calls them.</p>
          <p class="muted">1. Generate a hook. 2. Send a test. 3. Go live.</p>
          @if (!published()) {
            <p class="muted">Publish this agent first. The hook uses the published version.</p>
            @if (canEdit()) { <div class="row"><button type="button" class="btn btn-sm" (click)="publish.emit()">Publish</button></div> }
          } @else if (canEdit()) {
            <div class="row"><button type="button" class="btn btn-primary" [disabled]="busy()" (click)="generate()">Generate hook</button></div>
          } @else { <p class="muted">No hook yet. Someone who can edit this agent can create one.</p> }
        </div>
      } @else {
        <div class="box status">
          @if (canEdit()) {
            <label class="switch" title="Turn the hook on or off"><input type="checkbox" [checked]="v.on" (change)="toggle($event)" aria-label="Campaign hook on" /><i></i></label>
          } @else { <span class="tag" [class.ok]="v.on" [class.muted]="!v.on">{{ v.on ? 'On' : 'Off' }}</span> }
          <div class="txt">
            <h3>{{ v.on ? 'Receiving requests' : 'Off: new requests are refused' }}</h3>
            <p class="muted">
              @if (v.mode === 'adhoc') { Each request starts its own campaign. }
              @else { {{ v.waiting.contacts ? v.waiting.contacts + ' contacts waiting' : 'No contacts waiting' }} · next run {{ v.next_run }} }
            </p>
          </div>
          @if (v.mode === 'scheduled' && v.waiting.contacts && canRun()) { <button type="button" class="btn btn-sm" (click)="askRun()">Run now</button> }
        </div>

        @if (v.problem; as pr) {
          <div class="box warn" role="alert">
            <p>{{ pr.text }}</p>
            <div class="row">
              @if (pr.kind === 'run') { <a class="btn btn-sm" routerLink="/settings" [queryParams]="{ tab: 'billing' }">Buy minutes</a> }
              @else { <button type="button" class="btn btn-sm" (click)="filter.set('refused'); sub.set('requests')">View requests</button> }
            </div>
          </div>
        }

        <div class="seg subtabs" role="tablist" aria-label="Hook sections">
          <button type="button" role="tab" [class.on]="sub() === 'connect'" [attr.aria-selected]="sub() === 'connect'" (click)="sub.set('connect')">Connect</button>
          <button type="button" role="tab" [class.on]="sub() === 'when'" [attr.aria-selected]="sub() === 'when'" (click)="sub.set('when')">When to call</button>
          <button type="button" role="tab" [class.on]="sub() === 'requests'" [attr.aria-selected]="sub() === 'requests'" (click)="sub.set('requests')">Requests<span class="n">{{ v.log.length }}</span></button>
        </div>

        @if (sub() === 'connect') {
          @if (newKey(); as key) {
            <div class="box warn">
              <p><b>Copy your key now. You won't be able to see it again.</b></p>
              <div class="row">
                <span class="mono val">{{ shown() ? key : 'echo_hk_••••••••••••••••••••' }}</span>
                <button type="button" class="btn btn-sm" (click)="shown.set(!shown())">{{ shown() ? 'Hide' : 'Show' }}</button>
                <button type="button" class="btn btn-sm" (click)="copy(key, 'Key'); copied.set(true)">Copy</button>
                <button type="button" class="btn btn-sm btn-primary" (click)="newKey.set('')">I've copied it</button>
              </div>
            </div>
          }
          @if (v.body_changed; as ch) {
            <div class="box warn"><p>The body changed: @if (ch.added.length) { added {{ ch.added.join(', ') }}. } @if (ch.removed.length) { removed {{ ch.removed.join(', ') }}. } Update your system.</p></div>
          }
          <section class="box">
            <div class="kv"><span class="muted">URL</span><span class="mono">{{ url() }}</span><button type="button" class="btn btn-sm" (click)="copy(url(), 'URL')">Copy</button></div>
            <div class="kv"><span class="muted">Key</span><span class="muted">Ends in {{ v.key_hint }} · created {{ v.key_created }}</span>
              @if (canEdit()) { <button type="button" class="btn btn-sm" (click)="askReplace()">Replace</button> } @else { <span></span> }
            </div>
          </section>
          <section class="box">
            <div class="row">
              <h4>Sample request</h4><span class="grow"></span>
              <div class="seg" role="group" aria-label="Sample format">
                <button type="button" [class.on]="sample() === 'body'" (click)="sample.set('body')">Body</button>
                <button type="button" [class.on]="sample() === 'curl'" (click)="sample.set('curl')">cURL</button>
              </div>
              <button type="button" class="btn btn-sm" (click)="copy(sampleText(), 'Sample')">Copy</button>
            </div>
            <pre tabindex="0">{{ sampleText() }}</pre>
            @if (canEdit()) {
              <div class="row"><button type="button" class="btn btn-sm btn-primary" [disabled]="busy()" (click)="test()">Send test</button><span class="muted">Checks your setup. No call is placed.</span></div>
            }
          </section>
          <section class="box pad">
            <h4>Fields for each contact</h4>
            <div class="scroll">
              <table>
                <thead><tr><th>Field</th><th>Needed</th><th>What it is</th></tr></thead>
                <tbody>@for (f of v.fields; track f.key) { <tr><td class="mono">{{ f.key }}</td><td>{{ f.required ? 'Yes' : 'Optional' }}</td><td class="muted">{{ f.note }}</td></tr> }</tbody>
              </table>
            </div>
            <p class="muted">Up to 1,000 contacts in one request. Send each request_id once.</p>
          </section>
        }

        @if (sub() === 'when') {
          @if (canEdit()) {
            <div class="cards" role="radiogroup" aria-label="When to call">
              <label class="card-r" [class.on]="v.mode === 'adhoc'"><input type="radio" name="hook-mode" [checked]="v.mode === 'adhoc'" (click)="$event.preventDefault(); setMode('adhoc')" /><span><b>As requests arrive</b><span class="muted">Each request starts its own campaign.</span></span></label>
              <label class="card-r" [class.on]="v.mode === 'scheduled'"><input type="radio" name="hook-mode" [checked]="v.mode === 'scheduled'" (click)="$event.preventDefault(); setMode('scheduled')" /><span><b>On a schedule</b><span class="muted">Requests are collected into one campaign.</span></span></label>
            </div>
          } @else { <p>{{ v.mode === 'adhoc' ? 'As requests arrive. Each request starts its own campaign.' : v.schedule_text + '. Requests are collected into one campaign.' }}</p> }

          @if (v.mode === 'adhoc') { <p class="muted pad">Calls go out from 8:00 AM to 8:00 PM IST. Anything received later starts at the next opening.</p> }
          @else {
            @if (canEdit()) {
              <section class="box">
                <div class="row">
                  <div class="seg" role="group" aria-label="How often">
                    <button type="button" [class.on]="draft().every === 'daily'" (click)="patchDraft({ every: 'daily' })">Daily</button>
                    <button type="button" [class.on]="draft().every === 'weekly'" (click)="patchDraft({ every: 'weekly' })">Weekly</button>
                  </div>
                  @if (draft().every === 'weekly') {
                    <select class="input select" aria-label="Day" (change)="patchDraft({ weekday: +$any($event.target).value })">
                      @for (d of days; track d; let i = $index) { <option [value]="i + 1" [selected]="draft().weekday === i + 1">{{ d }}</option> }
                    </select>
                  }
                  <span class="muted">at</span>
                  <select class="input select" aria-label="Start time, India time" (change)="setTime(+$any($event.target).value)">
                    @for (t of times; track t.value) { <option [value]="t.value" [selected]="draft().hour * 60 + draft().minute === t.value">{{ t.label }}</option> }
                  </select>
                  <span class="muted">IST</span>
                </div>
                <p class="muted">{{ sentence() }}</p>
                @if (scheduleChanged()) {
                  <div class="row"><button type="button" class="btn btn-sm btn-primary" [disabled]="busy()" (click)="saveSchedule()">Save schedule</button><button type="button" class="btn btn-sm btn-ghost" (click)="draft.set(v.schedule)">Undo</button><span class="muted">Not saved yet</span></div>
                }
              </section>
            }
            <section class="box pad">
              <div class="row">
                <h4>Waiting for {{ v.next_run }}</h4><span class="grow"></span>
                @if (v.waiting.contacts && canRun()) { <button type="button" class="btn btn-sm btn-stop" (click)="askDiscard()">Discard all</button> }
              </div>
              @if (v.waiting.contacts) {
                <p class="muted">{{ v.waiting.contacts }} contacts from {{ v.waiting.requests }} {{ v.waiting.requests === 1 ? 'request' : 'requests' }}</p>
                <div class="scroll">
                  <table>
                    <thead><tr><th>Name</th><th>Phone</th><th>Primary ID</th><th>Request</th></tr></thead>
                    <tbody>
                      @for (w of v.waiting.rows; track $index) {
                        <tr><td>{{ w.name }} @if (w.replaced) { <span class="tag muted">Replaced by a later request</span> }</td><td class="mono">{{ w.phone }}</td><td>{{ w.primary_id }}</td><td>{{ w.request_id }}<div class="muted">{{ w.received }}</div></td></tr>
                      }
                    </tbody>
                  </table>
                </div>
              } @else { <p class="muted">No contacts waiting. Requests received before then join that run.</p> }
            </section>
          }
        }

        @if (sub() === 'requests') {
          <div class="seg subtabs" role="group" aria-label="Show">
            @for (f of filters; track f.key) { <button type="button" [class.on]="filter() === f.key" (click)="filter.set(f.key)">{{ f.label }}</button> }
          </div>
          <section class="box pad">
            @if (rows().length) {
              <div class="scroll">
                <table>
                  <thead><tr><th>Time</th><th>Request ID</th><th class="num">Accepted</th><th>Result</th></tr></thead>
                  <tbody>
                    @for (r of rows(); track r.ref) {
                      <tr class="click" tabindex="0" [attr.aria-expanded]="open() === r.ref" (click)="flip(r)" (keydown.enter)="flip(r)">
                        <td>{{ open() === r.ref ? '▾' : '▸' }} {{ r.time }}</td><td class="mono">{{ r.request_id }}</td><td class="num">{{ r.accepted }} of {{ r.sent }}</td><td><span class="tag" [class.ok]="r.tone === 'ok'" [class.bad]="r.tone === 'bad'">{{ r.result }}</span></td>
                      </tr>
                      @if (open() === r.ref) {
                        <tr><td colspan="4">
                          <p class="muted">Reply {{ r.code }} · {{ r.accepted }} accepted, {{ r.rejected.length }} rejected</p>
                          @for (bad of r.rejected; track bad.row) { <p>Row {{ bad.row }}{{ bad.primary_id ? ' (' + bad.primary_id + ')' : '' }}: {{ bad.reason }}</p> }
                          @if (r.campaign_id) { <a [routerLink]="['/campaigns', r.campaign_id]">Open campaign</a> }
                        </td></tr>
                      }
                    }
                  </tbody>
                </table>
              </div>
            } @else { <p class="muted">{{ v.log.length ? 'No requests of this kind.' : 'No requests yet. Send a test from Connect.' }}</p> }
          </section>
        }

        <div class="try">
          <span class="tag info">Prototype</span>
          <select class="input select" aria-label="Prototype: what to simulate" (change)="pick.set($any($event.target).value)">
            @for (k of sims(); track k.id) { <option [value]="k.id" [selected]="pick() === k.id">{{ k.label }}</option> }
          </select>
          <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="runSim()">Simulate</button>
        </div>
      }
    } @else if (!error()) { <p class="muted">Loading…</p> }
  `,
})
export class HookPanelComponent implements OnInit {
  readonly agentKey = input.required<string>();
  readonly published = input(true);
  readonly changed = output<HookView>();
  readonly publish = output<void>();
  private readonly api = inject(ApiService);

  protected readonly view = signal<HookView | null>(null);
  // error, note and ask are read by the dialog, which shows them where they cannot scroll away.
  readonly error = signal('');
  readonly note = signal('');
  protected readonly sub = signal<'connect' | 'when' | 'requests'>('connect');
  protected readonly pick = signal('good');
  protected readonly busy = signal(false);
  protected readonly newKey = signal('');
  protected readonly shown = signal(false);
  protected readonly copied = signal(false);
  protected readonly sample = signal<'body' | 'curl'>('body');
  protected readonly filter = signal<'all' | 'accepted' | 'refused' | 'test'>('all');
  protected readonly open = signal('');
  protected readonly showWaiting = signal(false);
  readonly ask = signal<Ask | null>(null);
  protected readonly draft = signal<HookSchedule>({ every: 'daily', weekday: 1, hour: 10, minute: 0 });
  protected readonly days = DAYS;
  protected readonly times = Array.from({ length: 21 }, (_, i) => { const value = 8 * 60 + i * 30; return { value, label: clock(Math.floor(value / 60), value % 60) }; });
  protected readonly filters = [{ key: 'all', label: 'All' }, { key: 'accepted', label: 'Accepted' }, { key: 'refused', label: 'Refused' }, { key: 'test', label: 'Tests' }] as const;

  protected readonly canEdit = () => previewCan('agents:edit');
  protected readonly canRun = () => previewCan('campaigns:create');
  protected readonly url = computed(() => new URL(this.api.apiBase || '/', window.location.origin).href.replace(/\/$/, '') + (this.view()?.path ?? ''));
  protected readonly sampleText = computed(() => {
    const body = JSON.stringify(this.view()?.body ?? {}, null, 2);
    return this.sample() === 'body' ? body : `curl -X POST "${this.url()}" \\\n  -H "Authorization: Bearer <your key>" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
  });
  protected readonly rows = computed(() => (this.view()?.log ?? []).filter((r) => this.filter() === 'all' || r.kind === this.filter()));
  protected readonly scheduleChanged = computed(() => JSON.stringify(this.draft()) !== JSON.stringify(this.view()?.schedule));
  protected readonly sentence = computed(() => {
    const d = this.draft();
    return `Runs ${d.every === 'weekly' ? `every ${DAYS[d.weekday - 1]}` : 'Monday to Saturday'} at ${clock(d.hour, d.minute)}. Calls stop at 8:00 PM and continue the next calling day.`;
  });
  protected readonly sims = computed(() => {
    const scheduled = this.view()?.mode === 'scheduled';
    const list: { id: string; label: string; kind: string; body?: object }[] = [
      { id: 'good', kind: 'good', label: 'A good request' }, { id: 'bad_rows', kind: 'bad_rows', label: 'A request with some bad rows' }, { id: 'none_valid', kind: 'none_valid', label: 'A request with no valid rows' },
      { id: 'repeat', kind: 'repeat', label: 'The last request sent again' }, { id: 'wrong_key', kind: 'wrong_key', label: 'A wrong key' }, { id: 'old_key', kind: 'old_key', label: 'The replaced key' },
      { id: 'hook_off', kind: 'hook_off', label: 'A request while the hook is off' }, { id: 'too_many', kind: 'too_many', label: 'More than 1,000 contacts' },
    ];
    return [...list, ...(scheduled
      ? [{ id: 'same', kind: 'same_contact', label: 'A waiting contact sent again' }, { id: 'next', kind: 'next_run', label: 'Skip to the next run' }, { id: 'next_nomin', kind: 'next_run', label: 'Next run with no minutes', body: { noMinutes: true } }]
      : [{ id: 'no_minutes', kind: 'no_minutes', label: 'A request with no minutes left' }, { id: 'after', kind: 'after_hours', label: 'A request after 8 PM' }])];
  });

  ngOnInit(): void { void this.call(); }

  /** Escape, and closing the dialog, ask here first. Returns false when the dialog must stay open. */
  escape(): boolean { if (this.ask()) { this.ask.set(null); return false; } return true; }
  mayClose(close: () => void): boolean {
    if (!this.newKey() || this.copied()) return true;
    this.ask.set({ title: 'Close without copying the key?', body: 'You can replace it later.', actions: [{ label: 'Close', cls: 'btn btn-stop', run: () => { this.newKey.set(''); close(); } }] });
    return false;
  }

  private async call(tail = '', method = 'GET', payload?: unknown): Promise<HookView | null> {
    this.busy.set(true); this.error.set(''); this.note.set('');
    try {
      const v = await this.api.campaignHook(this.agentKey(), tail, method, payload);
      // A schedule being edited survives other actions; it follows the server only when the saved one changes.
      const saved = JSON.stringify(this.view()?.schedule);
      this.view.set(v); this.changed.emit(v);
      if (v.schedule && JSON.stringify(v.schedule) !== saved) this.draft.set({ ...v.schedule });
      if (v.new_key) { this.newKey.set(v.new_key); this.shown.set(false); this.copied.set(false); this.sub.set('connect'); }
      if (v.message) this.note.set(v.message);
      return v;
    } catch (e) { this.error.set((e as Error).message); return null; }
    finally { this.busy.set(false); }
  }

  protected generate(): void { void this.call('', 'POST'); }
  protected test(): void { void this.call('/test', 'POST'); }
  protected async runSim(): Promise<void> {
    const k = this.sims().find((x) => x.id === this.pick()) ?? this.sims()[0];
    const v = await this.call('/simulate', 'POST', { kind: k.kind, ...k.body });
    // Show what the request did: the new line in the log, or what is still waiting.
    if (v) { this.sub.set(k.kind === 'next_run' || k.kind === 'same_contact' ? 'when' : 'requests'); this.filter.set('all'); }
  }
  protected flip(r: HookLogRow): void { this.open.set(this.open() === r.ref ? '' : r.ref); }
  protected copy(text: string, what: string): void { void navigator.clipboard?.writeText(text).then(() => this.note.set(`${what} copied.`), () => this.note.set(`Could not copy. Select the ${what.toLowerCase()} and copy it.`)); }
  protected patchDraft(p: Partial<HookSchedule>): void { this.draft.set({ ...this.draft(), ...p }); }
  protected setTime(total: number): void { this.patchDraft({ hour: Math.floor(total / 60), minute: total % 60 }); }

  protected toggle(e: Event): void {
    const box = e.target as HTMLInputElement; const on = box.checked; const v = this.view()!;
    if (on) { void this.call('', 'PATCH', { on: true }); return; }
    box.checked = true; // stays on until confirmed
    const kept = v.mode === 'scheduled' && v.waiting.contacts ? ` ${v.waiting.contacts} waiting contacts are kept.` : '';
    this.ask.set({ title: 'Turn the hook off?', body: `New requests will be refused. Campaigns already running continue.${kept}`, actions: [{ label: 'Turn off', cls: 'btn btn-stop', run: () => void this.call('', 'PATCH', { on: false }) }] });
  }

  /** A change to mode or schedule with contacts waiting asks what happens to them. */
  private withWaiting(title: string, change: Record<string, unknown>, canKeep: boolean): void {
    const n = this.view()?.waiting.contacts ?? 0;
    if (!n) { void this.call('', 'PATCH', change); return; }
    const send = (waiting?: string) => () => void this.call('', 'PATCH', { ...change, ...(waiting ? { waiting } : {}) });
    this.ask.set({ title, body: `${n} contacts are waiting. What should happen to them?`, actions: [
      { label: 'Discard', cls: 'btn btn-stop', run: send('discard') },
      ...(this.canRun() ? [{ label: 'Run now', cls: 'btn', run: send('run') }] : []),
      ...(canKeep ? [{ label: 'Keep for the next run', cls: 'btn btn-primary', run: send() }] : []),
    ] });
  }
  protected setMode(mode: 'adhoc' | 'scheduled'): void {
    if (this.view()?.mode === mode) return;
    this.withWaiting(mode === 'adhoc' ? 'Start calling as requests arrive?' : 'Call on a schedule?', { mode }, mode === 'scheduled');
  }
  protected saveSchedule(): void { this.withWaiting('Change the schedule?', { schedule: this.draft() }, true); }

  protected askRun(): void {
    const n = this.view()?.waiting.contacts ?? 0;
    this.ask.set({ title: 'Run now?', body: `Start one campaign with ${n} contacts now?`, actions: [{ label: 'Run now', cls: 'btn btn-primary', run: () => void this.call('/run-now', 'POST') }] });
  }
  protected askDiscard(): void {
    const n = this.view()?.waiting.contacts ?? 0;
    this.ask.set({ title: 'Discard waiting contacts?', body: `Remove ${n} waiting contacts? They will not be called. This can't be undone.`, actions: [{ label: 'Discard', cls: 'btn btn-stop', run: () => void this.call('/discard', 'POST') }] });
  }
  protected askReplace(): void {
    this.ask.set({ title: 'Replace key?', body: "The old key stops working now. Your system can't start calls until you update it.", actions: [{ label: 'Replace key', cls: 'btn btn-stop', run: () => void this.call('/replace-key', 'POST') }] });
  }
}
